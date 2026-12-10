import { z } from 'zod';

/**
 * `data/settings.json` (mode 600, SPEC §6). SERVER-SIDE ONLY: it may hold the Anthropic and
 * OpenRouter API keys. Keys are write-only: the browser only ever sees `has…ApiKey` flags.
 *
 * One file, one schema, read by the agent panel, the coach, the debrief and the problem
 * generator: they all run on the same provider/model.
 */
export const LlmProviderKind = z.enum(['claude-subscription', 'anthropic-api', 'openrouter']);
export type LlmProviderKind = z.infer<typeof LlmProviderKind>;

/** Model id, or `default` for the provider default. */
export const ModelId = z.string().trim().min(1).max(200);

const storedKey = z.string().min(1).max(20_000).optional();

export const Settings = z.object({
  /** `claude-subscription` uses the `claude` CLI login on the host (Claude Agent SDK). */
  provider: LlmProviderKind.default('claude-subscription'),
  /** Model id; `default` (or unset) means the provider default. */
  model: ModelId.optional(),
  /** Only for `anthropic-api`. Never sent to the browser. */
  anthropicApiKey: storedKey,
  /** Only for `openrouter`. Never sent to the browser. */
  openrouterApiKey: storedKey,
});
export type Settings = z.infer<typeof Settings>;

/** `GET /api/settings`: no key, not even masked — only whether one is stored. */
export const SettingsView = z.strictObject({
  provider: LlmProviderKind,
  /** As stored (`default` when unset). */
  model: z.string(),
  hasAnthropicApiKey: z.boolean(),
  hasOpenrouterApiKey: z.boolean(),
  /** Whether the `claude` CLI is installed and logged in (subscription provider). */
  cliAvailable: z.boolean(),
});
export type SettingsView = z.infer<typeof SettingsView>;

/**
 * A key field in a request: omitted keeps the stored key, `""` removes it, any other value
 * replaces it.
 */
const keyInput = z.string().trim().max(20_000).optional();

/** Body for `PUT /api/settings`. */
export const SettingsUpdate = z.strictObject({
  provider: LlmProviderKind,
  model: ModelId,
  anthropicApiKey: keyInput,
  openrouterApiKey: keyInput,
});
export type SettingsUpdate = z.infer<typeof SettingsUpdate>;

/** Body for `POST /api/settings/test`: a candidate configuration, not persisted. */
export const SettingsTestRequest = z.strictObject({
  provider: LlmProviderKind.optional(),
  model: ModelId.optional(),
  anthropicApiKey: keyInput,
  openrouterApiKey: keyInput,
});
export type SettingsTestRequest = z.infer<typeof SettingsTestRequest>;

export const SettingsTestResult = z.strictObject({
  ok: z.boolean(),
  message: z.string(),
});
export type SettingsTestResult = z.infer<typeof SettingsTestResult>;

/**
 * `GET /api/settings/status`: can the configured provider run right now? Cheap (no model
 * call): CLI login for the subscription, key presence + model id shape for API providers.
 */
export const SettingsStatus = z.strictObject({
  provider: LlmProviderKind,
  /** The model that will actually run (`default` = the `claude` CLI default). */
  model: z.string(),
  ready: z.boolean(),
  /** Why it is not ready, in words the user can act on. */
  reason: z.string().optional(),
});
export type SettingsStatus = z.infer<typeof SettingsStatus>;

/** One entry of `GET /api/settings/openrouter-models` (tool-calling models only). */
export const OpenRouterModel = z.strictObject({
  id: z.string().min(1),
  name: z.string(),
  contextLength: z.number().int().nonnegative().optional(),
  /** USD per million tokens, when OpenRouter publishes it. */
  promptPricePerM: z.number().nonnegative().optional(),
  completionPricePerM: z.number().nonnegative().optional(),
});
export type OpenRouterModel = z.infer<typeof OpenRouterModel>;

export const OpenRouterModelsResponse = z.strictObject({
  models: z.array(OpenRouterModel),
});
export type OpenRouterModelsResponse = z.infer<typeof OpenRouterModelsResponse>;

/** Providers whose model list comes from `GET /api/settings/models`. */
export const AnthropicProviderKind = z.enum(['claude-subscription', 'anthropic-api']);
export type AnthropicProviderKind = z.infer<typeof AnthropicProviderKind>;

/** One entry of `GET /api/settings/models?provider=…`. */
export const ProviderModel = z.strictObject({
  /** What goes into settings `model` (a CLI alias like `sonnet`, or a full model id). */
  id: z.string().min(1),
  displayName: z.string(),
  description: z.string().optional(),
});
export type ProviderModel = z.infer<typeof ProviderModel>;

export const ProviderModelsResponse = z.strictObject({
  provider: AnthropicProviderKind,
  /** Never contains `default` (the form always offers it first). */
  models: z.array(ProviderModel),
  /** What `default` runs, when the provider tells us (e.g. `Opus 5.5`). */
  defaultLabel: z.string().optional(),
  /** `live` = listed by the CLI / API; `fallback` = static list (reason in `error`). */
  source: z.enum(['live', 'fallback']),
  /** Why the live list is unavailable (scrubbed of keys). */
  error: z.string().optional(),
});
export type ProviderModelsResponse = z.infer<typeof ProviderModelsResponse>;
