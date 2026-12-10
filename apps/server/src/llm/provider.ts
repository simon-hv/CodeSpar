import type { Settings } from '@mock-coding/shared';

/**
 * Minimal text-completion interface over the configured provider (SPEC §6 providers). The
 * generator only needs "system + prompt → text"; the agent panel adds tool use on top.
 */
export interface CompletionRequest {
  system: string;
  prompt: string;
  /** Upper bound for the reply (API provider). */
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface LlmProvider {
  readonly name: string;
  complete(req: CompletionRequest): Promise<string>;
}

export async function createProvider(settings: Settings): Promise<LlmProvider> {
  if (settings.provider === 'anthropic-api') {
    if (!settings.anthropicApiKey) {
      throw new Error('provider anthropic-api needs anthropicApiKey in data/settings.json');
    }
    const { AnthropicApiProvider } = await import('./anthropicApi.js');
    return new AnthropicApiProvider(settings.anthropicApiKey, settings.model);
  }
  const { ClaudeSubscriptionProvider } = await import('./claudeSubscription.js');
  return new ClaudeSubscriptionProvider(settings.model);
}
