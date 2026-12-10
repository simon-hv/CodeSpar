import type { AgentProviderId, AgentSettings } from '@mock-coding/shared';
import { createApiKeyProvider } from './api-key.js';
import { createSubscriptionProvider } from './subscription.js';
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
}

export interface AgentProvider {
  readonly id: AgentProviderId;
  streamTurn(input: AgentTurnInput): Promise<AgentTurnResult>;
}

export interface ProviderContext {
  /** `data/sessions/<id>` (the SDK transcript id is stored here). */
  sessionDir: string;
  /** Empty host dir the CLI process runs in (never the workspace, so no stray CLAUDE.md). */
  agentCwd: string;
}

export const DEFAULT_API_MODEL = 'claude-sonnet-5';

export function resolveApiModel(model: string): string {
  return model === 'default' ? DEFAULT_API_MODEL : model;
}

export function resolveSubscriptionModel(model: string): string | undefined {
  return model === 'default' ? undefined : model;
}

export function createProvider(settings: AgentSettings, ctx: ProviderContext): AgentProvider {
  if (settings.provider === 'api-key') {
    if (!settings.apiKey) throw new Error('No Anthropic API key configured (open Settings)');
    return createApiKeyProvider(settings.apiKey, resolveApiModel(settings.model));
  }
  return createSubscriptionProvider({
    model: resolveSubscriptionModel(settings.model),
    sessionDir: ctx.sessionDir,
    cwd: ctx.agentCwd,
  });
}
