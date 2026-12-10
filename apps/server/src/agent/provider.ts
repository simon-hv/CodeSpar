import type { LlmProviderKind, Settings } from '@mock-coding/shared';
import { resolveModel } from '../settings.js';
import type { LlmUsage } from '../llm/usage.js';
import { createApiKeyProvider } from './api-key.js';
import { createOpenRouterAgentProvider } from './openrouter.js';
import { clearAgentSession, createSubscriptionProvider } from './subscription.js';
import type { ToolHost } from './tools.js';

export interface AgentTurnInput {
  /** The candidate's message plus the public brief/open-file context. */
  prompt: string;
  /** Static system prompt (brief, mode, tool policy). Never contains hidden data. */
  system: string;
  /** Model id, or "default" for the provider's default model. */
  model: string;
  host: ToolHost;
  signal: AbortSignal;
}

export interface AgentTurnResult {
  text: string;
  stopReason: string;
  /** Set by the Agent SDK provider: its session id, used to resume the conversation. */
  sessionId?: string;
  /** Tokens the provider reported for the whole turn (all tool-loop hops). */
  usage?: LlmUsage;
}

export interface AgentProvider {
  readonly id: LlmProviderKind;
  /**
   * True when the provider resumes the previous turns' conversation (Agent SDK session): the
   * service then skips resending an open file the model has already seen unchanged.
   */
  readonly keepsHistory?: boolean;
  streamTurn(input: AgentTurnInput): Promise<AgentTurnResult>;
}

export interface ProviderContext {
  /** `data/sessions/<id>` (the SDK transcript id is stored here). */
  sessionDir: string;
  /** Empty host dir the CLI process runs in (never the workspace, so no stray CLAUDE.md). */
  agentCwd: string;
}

/**
 * "New conversation" (SPEC §6): drops every provider's cross-turn context for the session.
 * Only the subscription provider keeps one (the Agent SDK transcript id it resumes); the API
 * providers build their message list per turn, so they hold nothing between prompts.
 */
export async function resetProviderContext(
  ctx: Pick<ProviderContext, 'sessionDir'>,
): Promise<void> {
  await clearAgentSession(ctx.sessionDir);
}

/** `default` → undefined so the `claude` CLI picks its own default. */
export function subscriptionModel(settings: Settings): string | undefined {
  const model = resolveModel(settings);
  return model === 'default' ? undefined : model;
}

export function createProvider(settings: Settings, ctx: ProviderContext): AgentProvider {
  switch (settings.provider) {
    case 'anthropic-api':
      if (!settings.anthropicApiKey) {
        throw new Error('No Anthropic API key configured. Add one in Settings.');
      }
      return createApiKeyProvider(settings.anthropicApiKey, resolveModel(settings));
    case 'openrouter':
      if (!settings.openrouterApiKey) {
        throw new Error('No OpenRouter API key configured. Add one in Settings.');
      }
      return createOpenRouterAgentProvider({
        apiKey: settings.openrouterApiKey,
        model: resolveModel(settings),
      });
    case 'claude-subscription':
      return createSubscriptionProvider({
        model: subscriptionModel(settings),
        sessionDir: ctx.sessionDir,
        cwd: ctx.agentCwd,
      });
  }
}
