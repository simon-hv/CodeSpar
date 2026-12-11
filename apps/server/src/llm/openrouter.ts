import type { OpenRouterModel } from '@codespar/shared';
import type { CompletionRequest, LlmProvider } from './provider.js';
import { fromOpenAiUsage, type LlmUsage } from './usage.js';

/**
 * OpenRouter (SPEC §6): OpenAI-compatible `/chat/completions`, always streamed (long generator
 * replies would otherwise hit idle timeouts), with function tools for the agent. The key only
 * ever goes into the Authorization header; every error message is scrubbed of it.
 */

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

export interface ToolCall {
  id: string;
  name: string;
  /** Parsed JSON arguments (`{}` when the model sent invalid JSON). */
  input: unknown;
}

export type ChatMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string };

export interface ToolDefinition {
  name: string;
  description: string;
  /** JSON Schema of the arguments. */
  parameters: Record<string, unknown>;
}

export interface ChatRequest {
  system: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  maxTokens?: number;
  signal?: AbortSignal;
  /** Text deltas as they stream. */
  onText?: (delta: string) => void;
}

export interface ChatResponse {
  text: string;
  toolCalls: ToolCall[];
  /** OpenAI finish reason: `stop`, `tool_calls`, `length`, … */
  finishReason: string;
  /** Token usage from the final stream chunk, when OpenRouter sends it. */
  usage?: LlmUsage;
}

export interface OpenRouterOptions {
  apiKey: string;
  model: string;
  baseUrl?: string;
  /** Tests inject a mock; defaults to the global fetch. */
  fetch?: typeof fetch;
}

export class OpenRouterError extends Error {
  override readonly name = 'OpenRouterError';
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export const OPENROUTER_APP_URL = 'https://github.com/simon-hv/CodeSpar';
export const OPENROUTER_APP_TITLE = 'CodeSpar';

export function redactSecret(text: string, secret: string): string {
  return secret ? text.split(secret).join('[redacted]') : text;
}

function headers(apiKey: string): Record<string, string> {
  return {
    'content-type': 'application/json',
    authorization: `Bearer ${apiKey}`,
    // OpenRouter app attribution (optional headers): the project, not the user's deployment.
    'HTTP-Referer': OPENROUTER_APP_URL,
    'X-Title': OPENROUTER_APP_TITLE,
  };
}

/** Builds the OpenAI-format request body (exported for tests). */
export function buildChatBody(model: string, req: ChatRequest): Record<string, unknown> {
  const messages: Record<string, unknown>[] = [{ role: 'system', content: req.system }];
  for (const m of req.messages) {
    if (m.role === 'tool') {
      messages.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content });
    } else if (m.role === 'assistant' && m.toolCalls?.length) {
      messages.push({
        role: 'assistant',
        content: m.content || null,
        tool_calls: m.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.input ?? {}) },
        })),
      });
    } else {
      messages.push({ role: m.role, content: m.content });
    }
  }
  return {
    model,
    messages,
    stream: true,
    // Token accounting in the final chunk (SPEC §6 "Token usage").
    usage: { include: true },
    ...(req.maxTokens ? { max_tokens: req.maxTokens } : {}),
    ...(req.tools?.length
      ? {
          tools: req.tools.map((tool) => ({
            type: 'function',
            function: {
              name: tool.name,
              description: tool.description,
              parameters: tool.parameters,
            },
          })),
          tool_choice: 'auto',
        }
      : {}),
  };
}

function parseArguments(args: string): unknown {
  if (!args.trim()) return {};
  try {
    return JSON.parse(args) as unknown;
  } catch {
    return {};
  }
}

interface StreamChunk {
  error?: { message?: string; code?: number | string };
  usage?: unknown;
  choices?: {
    delta?: {
      content?: string | null;
      tool_calls?: {
        index?: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }[];
    };
    finish_reason?: string | null;
  }[];
}

/** One streamed chat completion: text deltas + tool calls reassembled by index. */
export async function chatCompletion(
  opts: OpenRouterOptions,
  req: ChatRequest,
): Promise<ChatResponse> {
  const fetchFn = opts.fetch ?? globalThis.fetch;
  const url = `${opts.baseUrl ?? OPENROUTER_BASE_URL}/chat/completions`;
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: 'POST',
      headers: headers(opts.apiKey),
      body: JSON.stringify(buildChatBody(opts.model, req)),
      signal: req.signal,
    });
  } catch (err) {
    if (req.signal?.aborted) throw err;
    const detail = err instanceof Error ? err.message : String(err);
    throw new OpenRouterError(`Could not reach OpenRouter: ${redactSecret(detail, opts.apiKey)}`);
  }
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).slice(0, 600);
    throw new OpenRouterError(
      `OpenRouter returned ${res.status}: ${redactSecret(errorDetail(body), opts.apiKey) || res.statusText}`,
      res.status,
    );
  }
  if (!res.body) throw new OpenRouterError('OpenRouter returned an empty stream');

  let text = '';
  let finishReason = 'stop';
  let usage: LlmUsage | undefined;
  const calls = new Map<number, { id: string; name: string; args: string }>();

  const consume = (data: string) => {
    let chunk: StreamChunk;
    try {
      chunk = JSON.parse(data) as StreamChunk;
    } catch {
      return;
    }
    if (chunk.error) {
      throw new OpenRouterError(
        `OpenRouter stream error: ${redactSecret(String(chunk.error.message ?? 'unknown'), opts.apiKey)}`,
      );
    }
    if (chunk.usage) usage = fromOpenAiUsage(chunk.usage);
    const choice = chunk.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const delta = choice.delta;
    if (typeof delta?.content === 'string' && delta.content) {
      text += delta.content;
      req.onText?.(delta.content);
    }
    for (const part of delta?.tool_calls ?? []) {
      const index = typeof part.index === 'number' ? part.index : calls.size;
      const call = calls.get(index) ?? { id: '', name: '', args: '' };
      if (part.id) call.id = part.id;
      if (part.function?.name) call.name += part.function.name;
      if (part.function?.arguments) call.args += part.function.arguments;
      calls.set(index, call);
    }
  };

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const flushLine = (raw: string) => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    // SSE comments (`: OPENROUTER PROCESSING`) keep the connection alive; ignore them.
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (data && data !== '[DONE]') consume(data);
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline: number;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      flushLine(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
    }
  }
  buffer += decoder.decode();
  if (buffer) flushLine(buffer);

  const toolCalls = [...calls.entries()]
    .sort(([a], [b]) => a - b)
    .filter(([, call]) => call.name)
    .map(([index, call]) => ({
      id: call.id || `call_${index}`,
      name: call.name,
      input: parseArguments(call.args),
    }));
  return { text, toolCalls, finishReason, ...(usage ? { usage } : {}) };
}

/** `{"error":{"message":"…"}}` → the message; anything else as-is. */
function errorDetail(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown } };
    if (typeof parsed.error?.message === 'string') return parsed.error.message;
  } catch {
    // not JSON
  }
  return body;
}

// ---------------------------------------------------------------- key check + model catalog

/** `GET /key`: validates a key without spending tokens. */
export async function checkOpenRouterKey(
  apiKey: string,
  opts: { fetch?: typeof fetch; baseUrl?: string; signal?: AbortSignal } = {},
): Promise<{ ok: true } | { ok: false; message: string }> {
  const fetchFn = opts.fetch ?? globalThis.fetch;
  try {
    const res = await fetchFn(`${opts.baseUrl ?? OPENROUTER_BASE_URL}/key`, {
      headers: headers(apiKey),
      signal: opts.signal,
    });
    if (res.ok) return { ok: true };
    const body = (await res.text().catch(() => '')).slice(0, 400);
    return {
      ok: false,
      message: `OpenRouter returned ${res.status}: ${redactSecret(errorDetail(body), apiKey) || res.statusText}`,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `Could not reach OpenRouter: ${redactSecret(detail, apiKey)}` };
  }
}

interface RawModel {
  id?: unknown;
  name?: unknown;
  context_length?: unknown;
  supported_parameters?: unknown;
  architecture?: { output_modalities?: unknown };
  pricing?: { prompt?: unknown; completion?: unknown };
  top_provider?: { max_completion_tokens?: unknown };
}

/** Model id → max output tokens, filled with the catalog (server-side only). */
const maxCompletion = new Map<string, number>();

function pricePerM(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1_000_000 * 1000) / 1000 : undefined;
}

/**
 * The public catalog filtered to what the agent/generator can use: models that accept `tools`
 * and answer in text. `:batch` variants are dropped (not interactive). Sorted by id.
 */
export function filterToolModels(raw: unknown): OpenRouterModel[] {
  const data = (raw as { data?: unknown })?.data;
  if (!Array.isArray(data)) return [];
  const models: OpenRouterModel[] = [];
  for (const entry of data as RawModel[]) {
    if (typeof entry.id !== 'string' || !entry.id || entry.id.endsWith(':batch')) continue;
    const params = Array.isArray(entry.supported_parameters) ? entry.supported_parameters : [];
    if (!params.includes('tools')) continue;
    const outputs = entry.architecture?.output_modalities;
    if (Array.isArray(outputs) && !outputs.includes('text')) continue;
    const contextLength =
      typeof entry.context_length === 'number' && entry.context_length >= 0
        ? Math.floor(entry.context_length)
        : undefined;
    const promptPricePerM = pricePerM(entry.pricing?.prompt);
    const completionPricePerM = pricePerM(entry.pricing?.completion);
    models.push({
      id: entry.id,
      name: typeof entry.name === 'string' && entry.name ? entry.name : entry.id,
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(promptPricePerM !== undefined ? { promptPricePerM } : {}),
      ...(completionPricePerM !== undefined ? { completionPricePerM } : {}),
    });
  }
  return models.sort((a, b) => a.id.localeCompare(b.id));
}

const MODELS_TTL_MS = 30 * 60_000;
let modelsCache: { at: number; models: OpenRouterModel[] } | undefined;

/** Tool-calling models, fetched server-side (public endpoint, no key) and cached 30 min. */
export async function listToolModels(
  opts: { refresh?: boolean; fetch?: typeof fetch; baseUrl?: string; now?: number } = {},
): Promise<OpenRouterModel[]> {
  const now = opts.now ?? Date.now();
  if (!opts.refresh && modelsCache && now - modelsCache.at < MODELS_TTL_MS) {
    return modelsCache.models;
  }
  const fetchFn = opts.fetch ?? globalThis.fetch;
  try {
    const res = await fetchFn(
      `${opts.baseUrl ?? OPENROUTER_BASE_URL}/models?supported_parameters=tools`,
      { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) },
    );
    if (!res.ok) throw new OpenRouterError(`OpenRouter models returned ${res.status}`, res.status);
    const raw: unknown = await res.json();
    const models = filterToolModels(raw);
    modelsCache = { at: now, models };
    maxCompletion.clear();
    const data = (raw as { data?: unknown }).data;
    for (const entry of Array.isArray(data) ? (data as RawModel[]) : []) {
      const cap = entry.top_provider?.max_completion_tokens;
      if (typeof entry.id === 'string' && typeof cap === 'number' && cap > 0) {
        maxCompletion.set(entry.id, cap);
      }
    }
    return models;
  } catch (err) {
    if (modelsCache) return modelsCache.models; // stale beats nothing on a transient failure
    throw err instanceof OpenRouterError
      ? err
      : new OpenRouterError(
          `Could not load the OpenRouter model list: ${err instanceof Error ? err.message : String(err)}`,
        );
  }
}

/** Tests only. */
export function clearModelsCache(): void {
  modelsCache = undefined;
  maxCompletion.clear();
}

/**
 * The generator asks for up to 64k output tokens; many OpenRouter models cap lower and the
 * request would be refused. Clamp to the catalog's `max_completion_tokens` when known.
 */
export async function clampMaxTokens(
  opts: Pick<OpenRouterOptions, 'model' | 'fetch' | 'baseUrl'>,
  wanted: number | undefined,
): Promise<number | undefined> {
  if (!wanted) return wanted;
  try {
    await listToolModels({ fetch: opts.fetch, baseUrl: opts.baseUrl });
  } catch {
    return wanted;
  }
  const cap = maxCompletion.get(opts.model);
  return cap ? Math.min(wanted, cap) : wanted;
}

// ---------------------------------------------------------------- text completion (generator)

export class OpenRouterProvider implements LlmProvider {
  readonly name = 'openrouter';

  constructor(private readonly opts: OpenRouterOptions) {}

  async complete(req: CompletionRequest): Promise<string> {
    const res = await chatCompletion(this.opts, {
      system: req.system,
      messages: [{ role: 'user', content: req.prompt }],
      maxTokens: await clampMaxTokens(this.opts, req.maxTokens),
      signal: req.signal,
    });
    if (res.finishReason === 'length') {
      throw new Error('model reply truncated (max_tokens reached)');
    }
    if (!res.text.trim()) throw new Error('OpenRouter returned an empty reply');
    return res.text;
  }
}
