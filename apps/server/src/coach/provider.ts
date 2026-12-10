import type { AgentProviderId, AgentSettings } from '@mock-coding/shared';
import { resolveApiModel, resolveSubscriptionModel } from '../agent/provider.js';
import { createCoachApiKeyProvider } from './api-key.js';
import { createCoachSubscriptionProvider } from './subscription.js';

export interface CoachTurnInput {
  /** Separate system prompt: never the agent's, and never sent to the browser. */
  system: string;
  prompt: string;
  signal: AbortSignal;
}

export interface CoachProvider {
  readonly id: AgentProviderId;
  /** One short coach answer, free of tools: the coach cannot read or edit the workspace. */
  stream(input: CoachTurnInput): Promise<string>;
}

export interface CoachProviderContext {
  sessionDir: string;
  /** Empty host dir the CLI process runs in (never the workspace). */
  coachCwd: string;
}

/** Same provider settings as the candidate's agent (Settings), own system prompt. */
export function createCoachProvider(
  settings: AgentSettings,
  ctx: CoachProviderContext,
): CoachProvider {
  if (settings.provider === 'api-key') {
    if (!settings.apiKey) throw new Error('No Anthropic API key configured (open Settings)');
    return createCoachApiKeyProvider(settings.apiKey, resolveApiModel(settings.model));
  }
  return createCoachSubscriptionProvider({
    model: resolveSubscriptionModel(settings.model),
    cwd: ctx.coachCwd,
  });
}
