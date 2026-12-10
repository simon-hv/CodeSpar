import type { Settings } from '@mock-coding/shared';
import { resolveModel } from '../settings.js';

/**
 * Minimal text-completion interface over the configured provider (SPEC §6 providers). The
 * generator only needs "system + prompt → text"; the agent panel adds tool use on top.
 */
export interface CompletionRequest {
  system: string;
  prompt: string;
  /** Upper bound for the reply (API providers). */
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface LlmProvider {
  readonly name: string;
  complete(req: CompletionRequest): Promise<string>;
}

export async function createProvider(settings: Settings): Promise<LlmProvider> {
  const model = resolveModel(settings);
  if (settings.provider === 'anthropic-api') {
    if (!settings.anthropicApiKey) {
      throw new Error('No Anthropic API key configured. Add one in Settings.');
    }
    const { AnthropicApiProvider } = await import('./anthropicApi.js');
    return new AnthropicApiProvider(settings.anthropicApiKey, model);
  }
  if (settings.provider === 'openrouter') {
    if (!settings.openrouterApiKey) {
      throw new Error('No OpenRouter API key configured. Add one in Settings.');
    }
    const { OpenRouterProvider } = await import('./openrouter.js');
    return new OpenRouterProvider({ apiKey: settings.openrouterApiKey, model });
  }
  const { ClaudeSubscriptionProvider } = await import('./claudeSubscription.js');
  return new ClaudeSubscriptionProvider(model === 'default' ? undefined : model);
}
