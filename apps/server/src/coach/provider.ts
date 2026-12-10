import type { LlmProviderKind, Settings } from '@mock-coding/shared';
import { subscriptionModel } from '../agent/provider.js';
import { resolveModel } from '../settings.js';
import type { LlmUsage } from '../llm/usage.js';
import { createCoachApiKeyProvider } from './api-key.js';
import { createCoachOpenRouterProvider } from './openrouter.js';
import { createCoachSubscriptionProvider } from './subscription.js';

export interface CoachTurnInput {
  /** Separate system prompt: never the agent's, and never sent to the browser. */
  system: string;
  prompt: string;
  signal: AbortSignal;
  /**
   * Length of `prompt`'s stable prefix (same for every request of the session). API-key
   * providers put a prompt-cache breakpoint there; the others ignore it.
   */
  cachePrefixChars?: number;
  /** Called with the tokens the provider reported for this request (SPEC §6 "Token usage"). */
  onUsage?: (usage: LlmUsage) => void;
}

export interface CoachProvider {
  readonly id: LlmProviderKind;
  /** One short coach answer, free of tools: the coach cannot read or edit the workspace. */
  stream(input: CoachTurnInput): Promise<string>;
}

export interface CoachProviderContext {
  sessionDir: string;
  /** Empty host dir the CLI process runs in (never the workspace). */
  coachCwd: string;
}

/** Same provider settings as the candidate's agent (Settings), own system prompt. */
export function createCoachProvider(settings: Settings, ctx: CoachProviderContext): CoachProvider {
  switch (settings.provider) {
    case 'anthropic-api':
      if (!settings.anthropicApiKey) {
        throw new Error('No Anthropic API key configured. Add one in Settings.');
      }
      return createCoachApiKeyProvider(settings.anthropicApiKey, resolveModel(settings));
    case 'openrouter':
      if (!settings.openrouterApiKey) {
        throw new Error('No OpenRouter API key configured. Add one in Settings.');
      }
      return createCoachOpenRouterProvider({
        apiKey: settings.openrouterApiKey,
        model: resolveModel(settings),
      });
    case 'claude-subscription':
      return createCoachSubscriptionProvider({
        model: subscriptionModel(settings),
        cwd: ctx.coachCwd,
      });
  }
}
