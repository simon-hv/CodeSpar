import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Token usage per model request (SPEC §6 "Token usage"). Providers report what the API/CLI
 * returned; the agent and coach services append one line per request to
 * `data/sessions/<id>/usage.jsonl` (server-side only, numbers only: no prompt text) and log it.
 */
export interface LlmUsage {
  /** Model API calls behind this request (tool-loop hops, regenerations). */
  calls: number;
  /** Uncached input tokens. */
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
  /** Reported by the Agent SDK / OpenRouter; list price, not what a subscription is billed. */
  costUsd?: number;
}

export const emptyUsage = (): LlmUsage => ({
  calls: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
});

export function addUsage(total: LlmUsage, more: LlmUsage | undefined): LlmUsage {
  if (!more) return total;
  const cost =
    total.costUsd !== undefined || more.costUsd !== undefined
      ? (total.costUsd ?? 0) + (more.costUsd ?? 0)
      : undefined;
  return {
    calls: total.calls + more.calls,
    inputTokens: total.inputTokens + more.inputTokens,
    outputTokens: total.outputTokens + more.outputTokens,
    cacheCreationInputTokens: total.cacheCreationInputTokens + more.cacheCreationInputTokens,
    cacheReadInputTokens: total.cacheReadInputTokens + more.cacheReadInputTokens,
    ...(cost !== undefined ? { costUsd: cost } : {}),
  };
}

const num = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

/** Anthropic Messages API / Agent SDK `usage` object (snake_case). */
export function fromAnthropicUsage(raw: unknown, calls = 1, costUsd?: number): LlmUsage {
  const u = (raw ?? {}) as Record<string, unknown>;
  return {
    calls,
    inputTokens: num(u.input_tokens),
    outputTokens: num(u.output_tokens),
    cacheCreationInputTokens: num(u.cache_creation_input_tokens),
    cacheReadInputTokens: num(u.cache_read_input_tokens),
    ...(typeof costUsd === 'number' ? { costUsd } : {}),
  };
}

/** OpenAI-format `usage` (OpenRouter): prompt tokens include the cached ones. */
export function fromOpenAiUsage(raw: unknown): LlmUsage {
  const u = (raw ?? {}) as Record<string, unknown>;
  const details = (u.prompt_tokens_details ?? {}) as Record<string, unknown>;
  const cached = num(details.cached_tokens);
  return {
    calls: 1,
    inputTokens: Math.max(0, num(u.prompt_tokens) - cached),
    outputTokens: num(u.completion_tokens),
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: cached,
    ...(typeof u.cost === 'number' ? { costUsd: u.cost } : {}),
  };
}

/** Rough size estimate (≈ 4 characters per token) for the prompt-part breakdown. */
export const estimateTokens = (chars: number): number => Math.ceil(chars / 4);

export interface UsageRecord {
  kind: 'agent' | 'coach';
  provider: string;
  model: string;
  /** Agent turns: Ask (`chat`) or Agent (`edit`). */
  mode?: string;
  ok: boolean;
  durationMs: number;
  /** Characters of each part we sent (system, brief, prompt, open file, …). */
  promptChars: Record<string, number>;
  /** What the provider reported; absent when it reported nothing (e.g. aborted turn). */
  usage?: LlmUsage;
  /** Extra numeric facts (tool calls, tool output chars, guard attempts, …). */
  extra?: Record<string, number | boolean | string>;
}

export interface UsageLogger {
  info: (obj: object, msg: string) => void;
}

/** Appends one line to `<sessionDir>/usage.jsonl` (mode 600) and logs it. Never throws. */
export async function recordUsage(
  sessionDir: string,
  record: UsageRecord,
  logger?: UsageLogger,
): Promise<void> {
  const line = { ts: new Date().toISOString(), ...record };
  try {
    await mkdir(sessionDir, { recursive: true, mode: 0o700 });
    await writeFile(path.join(sessionDir, 'usage.jsonl'), `${JSON.stringify(line)}\n`, {
      mode: 0o600,
      flag: 'a',
    });
  } catch {
    // Accounting must never break a turn.
  }
  logger?.info(
    {
      kind: record.kind,
      provider: record.provider,
      model: record.model,
      mode: record.mode,
      ok: record.ok,
      durationMs: record.durationMs,
      promptChars: record.promptChars,
      usage: record.usage,
      ...record.extra,
    },
    `llm usage (${record.kind})`,
  );
}
