import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { query, type ModelInfo, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type {
  AnthropicProviderKind,
  ProviderModel,
  ProviderModelsResponse,
  Settings,
} from '@mock-coding/shared';
import { DEFAULT_ANTHROPIC_MODEL, redactKeys } from '../settings.js';

/**
 * Model lists for the two Anthropic providers (SPEC §6), behind `GET /api/settings/models`:
 * - subscription: the Agent SDK's `supportedModels()` (what the `claude` CLI login can use);
 * - API key: `GET https://api.anthropic.com/v1/models` with the stored key.
 * Live lists are cached 30 min; on any error the response is a static fallback list with the
 * reason (scrubbed of keys). The key only ever goes into the `x-api-key` header.
 */

export const ANTHROPIC_MODELS_URL = 'https://api.anthropic.com/v1/models';

const LIVE_TTL_MS = 30 * 60_000;
/** Failures are cached briefly so a dead CLI is not respawned on every render. */
const FALLBACK_TTL_MS = 60_000;
const CLI_TIMEOUT_MS = 20_000;
const API_TIMEOUT_MS = 15_000;
const MAX_PAGES = 5;

export const FALLBACK_MODELS: Record<AnthropicProviderKind, ProviderModel[]> = {
  'claude-subscription': [
    { id: 'opus', displayName: 'Opus', description: '`claude` CLI alias (latest Opus)' },
    { id: 'sonnet', displayName: 'Sonnet', description: '`claude` CLI alias (latest Sonnet)' },
    { id: 'haiku', displayName: 'Haiku', description: '`claude` CLI alias (latest Haiku)' },
  ],
  'anthropic-api': [
    { id: 'claude-sonnet-5', displayName: 'Claude Sonnet 5' },
    { id: 'claude-opus-5', displayName: 'Claude Opus 5' },
    { id: 'claude-opus-4-5', displayName: 'Claude Opus 4.5' },
    { id: 'claude-sonnet-4-5', displayName: 'Claude Sonnet 4.5' },
    { id: 'claude-haiku-4-5', displayName: 'Claude Haiku 4.5' },
  ],
};

export type SubscriptionModelLister = () => Promise<
  Pick<ModelInfo, 'value' | 'displayName' | 'description' | 'resolvedModel'>[]
>;

export interface ListModelsOptions {
  refresh?: boolean;
  fetch?: typeof fetch;
  /** Tests: replaces the Agent SDK call. */
  listSubscriptionModels?: SubscriptionModelLister;
  now?: number;
}

/** Asks the `claude` CLI (through the Agent SDK) which models the login can use. */
export const sdkSubscriptionModels: SubscriptionModelLister = async () => {
  const cwd = path.join(tmpdir(), 'mock-coding-llm');
  await mkdir(cwd, { recursive: true });
  const env = { ...process.env };
  // Never let an ambient API key replace the subscription login.
  delete env.ANTHROPIC_API_KEY;
  // Streaming-input mode with a prompt that never yields: the CLI starts, answers control
  // requests, and never sends a message (no tokens spent).
  const idle: AsyncIterable<SDKUserMessage> = {
    [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => undefined) }),
  };
  const q = query({
    prompt: idle,
    options: {
      cwd,
      tools: [],
      mcpServers: {},
      strictMcpConfig: true,
      settingSources: [],
      persistSession: false,
      env,
    },
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      q.supportedModels(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('the `claude` CLI did not answer in time')),
          CLI_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
    q.close();
  }
};

function fromSdk(rows: Awaited<ReturnType<SubscriptionModelLister>>) {
  const byResolved = new Map<string, string>();
  for (const row of rows) {
    if (row.value !== 'default' && row.resolvedModel) {
      if (!byResolved.has(row.resolvedModel)) byResolved.set(row.resolvedModel, row.displayName);
    }
  }
  const def = rows.find((row) => row.value === 'default');
  const defaultLabel = def?.resolvedModel
    ? (byResolved.get(def.resolvedModel) ?? def.resolvedModel)
    : undefined;
  const seen = new Set<string>();
  const models: ProviderModel[] = [];
  for (const row of rows) {
    if (!row.value || row.value === 'default' || seen.has(row.value)) continue;
    seen.add(row.value);
    const alias = row.resolvedModel && row.resolvedModel !== row.value;
    const parts = [alias ? `→ ${row.resolvedModel}` : '', row.description ?? ''].filter(Boolean);
    models.push({
      id: row.value,
      displayName: row.displayName || row.value,
      ...(parts.length ? { description: parts.join(' · ') } : {}),
    });
  }
  return { models, ...(defaultLabel ? { defaultLabel } : {}) };
}

interface RawApiModel {
  id?: unknown;
  display_name?: unknown;
}

async function apiModels(apiKey: string, fetchFn: typeof fetch): Promise<ProviderModel[]> {
  const models: ProviderModel[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(ANTHROPIC_MODELS_URL);
    url.searchParams.set('limit', '1000');
    if (after) url.searchParams.set('after_id', after);
    const res = await fetchFn(url.toString(), {
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    if (!res.ok) {
      const body = (await res.text().catch(() => '')).slice(0, 400);
      throw new Error(
        `Anthropic API returned ${res.status}: ${apiErrorDetail(body) || res.statusText}`,
      );
    }
    const json = (await res.json()) as { data?: unknown; has_more?: unknown; last_id?: unknown };
    for (const entry of Array.isArray(json.data) ? (json.data as RawApiModel[]) : []) {
      if (typeof entry.id !== 'string' || !entry.id) continue;
      models.push({
        id: entry.id,
        displayName:
          typeof entry.display_name === 'string' && entry.display_name
            ? entry.display_name
            : entry.id,
      });
    }
    if (json.has_more !== true || typeof json.last_id !== 'string') break;
    after = json.last_id;
  }
  if (!models.length) throw new Error('Anthropic API returned no models');
  return models;
}

function apiErrorDetail(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown } };
    if (typeof parsed.error?.message === 'string') return parsed.error.message;
  } catch {
    // not JSON
  }
  return body;
}

const cache = new Map<string, { at: number; ttl: number; value: ProviderModelsResponse }>();
const inflight = new Map<string, Promise<ProviderModelsResponse>>();

function cacheKey(provider: AnthropicProviderKind, settings: Settings): string {
  if (provider === 'claude-subscription') return provider;
  // Per key (a different key may see other models); never keep the key itself in memory twice.
  const key = settings.anthropicApiKey ?? '';
  return `${provider}:${createHash('sha256').update(key).digest('hex').slice(0, 16)}`;
}

function fallback(provider: AnthropicProviderKind, error: string): ProviderModelsResponse {
  return {
    provider,
    models: FALLBACK_MODELS[provider],
    ...(provider === 'anthropic-api' ? { defaultLabel: DEFAULT_ANTHROPIC_MODEL } : {}),
    source: 'fallback',
    error,
  };
}

async function load(
  provider: AnthropicProviderKind,
  settings: Settings,
  opts: ListModelsOptions,
): Promise<ProviderModelsResponse> {
  try {
    if (provider === 'claude-subscription') {
      const rows = await (opts.listSubscriptionModels ?? sdkSubscriptionModels)();
      const { models, defaultLabel } = fromSdk(rows);
      if (!models.length) throw new Error('the `claude` CLI listed no models');
      return { provider, models, ...(defaultLabel ? { defaultLabel } : {}), source: 'live' };
    }
    if (!settings.anthropicApiKey) {
      return fallback(provider, 'No Anthropic API key stored: save one to list its models.');
    }
    const models = await apiModels(settings.anthropicApiKey, opts.fetch ?? globalThis.fetch);
    return { provider, models, defaultLabel: DEFAULT_ANTHROPIC_MODEL, source: 'live' };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    const what = provider === 'claude-subscription' ? 'the `claude` CLI' : 'the Anthropic API';
    return fallback(
      provider,
      `Could not list models from ${what}: ${redactKeys(detail, settings)}`,
    );
  }
}

/** Never throws: errors become a `fallback` response. */
export async function listProviderModels(
  provider: AnthropicProviderKind,
  settings: Settings,
  opts: ListModelsOptions = {},
): Promise<ProviderModelsResponse> {
  const key = cacheKey(provider, settings);
  const now = opts.now ?? Date.now();
  const hit = cache.get(key);
  if (!opts.refresh && hit && now - hit.at < hit.ttl) return hit.value;
  const pending = inflight.get(key);
  if (pending) return pending;
  const job = load(provider, settings, opts)
    .then((value) => {
      // A stale live list beats a fresh fallback on a transient failure.
      if (value.source === 'fallback' && hit?.value.source === 'live') return hit.value;
      cache.set(key, {
        at: now,
        ttl: value.source === 'live' ? LIVE_TTL_MS : FALLBACK_TTL_MS,
        value,
      });
      return value;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, job);
  return job;
}

/** Tests only. */
export function clearProviderModelsCache(): void {
  cache.clear();
  inflight.clear();
}
