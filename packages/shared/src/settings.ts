import { z } from 'zod';

/**
 * `data/settings.json` (mode 600, SPEC §6). SERVER-SIDE ONLY: it may hold the Anthropic API key,
 * which is never returned to the browser.
 */
export const LlmProviderKind = z.enum(['claude-subscription', 'anthropic-api']);
export type LlmProviderKind = z.infer<typeof LlmProviderKind>;

export const Settings = z.object({
  /** `claude-subscription` uses the `claude` CLI login on the host (Claude Agent SDK). */
  provider: LlmProviderKind.default('claude-subscription'),
  /** Model id; provider default when unset. */
  model: z.string().min(1).optional(),
  /** Only for `anthropic-api`. Never sent to the browser. */
  anthropicApiKey: z.string().min(1).optional(),
});
export type Settings = z.infer<typeof Settings>;
