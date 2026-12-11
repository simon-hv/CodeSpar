import type { Options } from '@anthropic-ai/claude-agent-sdk';

/**
 * Agent SDK options shared by every Claude-subscription call of the agent and the coach.
 *
 * Without them the `claude` CLI loads the host user's configuration: settings, plugins, and
 * the claude.ai cloud connectors of the logged-in account (Vercel, Supabase, …). Those
 * connectors register asynchronously and are then injected into every following request as
 * hundreds of tool definitions — measured at ≈ 340 000 input tokens per model call after the
 * first tool call of a turn (SPEC §6 "Token usage"). They are also tools the candidate's agent
 * must never have. So: no filesystem settings, only our own MCP servers, connectors off.
 */
export function isolatedSdkOptions(): Pick<
  Options,
  'settingSources' | 'strictMcpConfig' | 'settings'
> {
  return {
    settingSources: [],
    strictMcpConfig: true,
    settings: { disableClaudeAiConnectors: true },
  };
}

/** Process env for the CLI: the subscription login only, never an ambient API key. */
export function subscriptionEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.API_BASE_URL;
  // Older CLIs: the env switch for the claude.ai connectors.
  env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false';
  return env;
}
