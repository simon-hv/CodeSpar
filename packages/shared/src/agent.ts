import { z } from 'zod';

/**
 * SPEC §6 — the candidate's agent panel. Everything the browser receives is free of secrets:
 * settings are returned masked (or without the key at all), and this module never carries the
 * raw key into a client payload.
 */

export const AgentProviderId = z.enum(['api-key', 'subscription']);
export type AgentProviderId = z.infer<typeof AgentProviderId>;

export const AgentPanelMode = z.enum(['chat', 'edit']);
export type AgentPanelMode = z.infer<typeof AgentPanelMode>;

/** Settings file contents (server-side only, `data/settings.json` mode 600). */
export const AgentSettings = z.strictObject({
  provider: AgentProviderId,
  model: z.string().min(1).max(200),
  /** Present only in the stored file / server calls. Never serialized to the browser. */
  apiKey: z.string().max(20000).optional(),
});
export type AgentSettings = z.infer<typeof AgentSettings>;

/** What `GET /api/settings` returns: no key, only a mask and a flag. */
export const AgentSettingsView = z.strictObject({
  provider: AgentProviderId,
  model: z.string(),
  hasApiKey: z.boolean(),
  apiKeyMasked: z.string().optional(),
  /** Whether the `claude` CLI is installed and logged in (subscription provider). */
  cliAvailable: z.boolean(),
});
export type AgentSettingsView = z.infer<typeof AgentSettingsView>;

export const AgentSettingsUpdate = z.strictObject({
  provider: AgentProviderId,
  model: z.string().min(1).max(200),
  /** Omit/empty to keep the stored key; a non-empty value replaces it. */
  apiKey: z.string().max(20000).optional(),
});
export type AgentSettingsUpdate = z.infer<typeof AgentSettingsUpdate>;

export const AgentSettingsTestResult = z.strictObject({
  ok: z.boolean(),
  message: z.string(),
});
export type AgentSettingsTestResult = z.infer<typeof AgentSettingsTestResult>;

/** Body for `POST /api/settings/test`: a candidate configuration, not persisted. */
export const AgentSettingsTestRequest = z.strictObject({
  provider: AgentProviderId.optional(),
  model: z.string().min(1).max(200).optional(),
  /** When omitted/empty, the stored key is used. Never returned. */
  apiKey: z.string().max(20000).optional(),
});
export type AgentSettingsTestRequest = z.infer<typeof AgentSettingsTestRequest>;

// ---------------------------------------------------------------- WebSocket: /ws/sessions/:id/agent

export const OpenFileContext = z.strictObject({
  path: z.string().min(1).max(1024),
  content: z.string().max(500_000),
});
export type OpenFileContext = z.infer<typeof OpenFileContext>;

/** Client → server. */
export const AgentClientMessage = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('prompt'),
    text: z.string().min(1).max(20000),
    openFile: OpenFileContext.optional(),
  }),
  z.strictObject({
    type: z.literal('approval'),
    proposalId: z.string().min(1).max(200),
    decision: z.enum(['approved', 'rejected']),
  }),
  z.strictObject({ type: z.literal('stop') }),
]);
export type AgentClientMessage = z.infer<typeof AgentClientMessage>;

/** Server → client. */
export const AgentServerMessage = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('ready'),
    provider: AgentProviderId,
    model: z.string(),
    mode: AgentPanelMode,
    hasApiKey: z.boolean(),
  }),
  z.strictObject({ type: z.literal('text'), delta: z.string() }),
  z.strictObject({
    type: z.literal('tool_call'),
    callId: z.string(),
    /** Base tool name (the SDK exposes MCP tools as `mcp__<server>__<name>`). */
    tool: z.string(),
    input: z.unknown(),
    state: z.enum(['running', 'awaiting_approval', 'done', 'error']),
  }),
  z.strictObject({ type: z.literal('tool_output'), callId: z.string(), chunk: z.string() }),
  z.strictObject({
    type: z.literal('tool_result'),
    callId: z.string(),
    output: z.string(),
    isError: z.boolean(),
  }),
  z.strictObject({
    type: z.literal('proposal'),
    proposalId: z.string(),
    kind: z.enum(['diff', 'command']),
    path: z.string().optional(),
    command: z.string().optional(),
    /** Unified diff (for the log/accessibility); the UI shows a Monaco diff of the contents. */
    diff: z.string().optional(),
    oldContent: z.string().optional(),
    newContent: z.string().optional(),
  }),
  z.strictObject({
    type: z.literal('approval_resolved'),
    proposalId: z.string(),
    decision: z.enum(['approved', 'rejected']),
    decisionMs: z.number().int(),
    timedOut: z.boolean().optional(),
  }),
  z.strictObject({ type: z.literal('turn_end'), stopReason: z.string(), ok: z.boolean() }),
  z.strictObject({ type: z.literal('error'), message: z.string(), retryable: z.boolean() }),
]);
export type AgentServerMessage = z.infer<typeof AgentServerMessage>;

/** The MCP server name used by the Agent SDK; tool names arrive prefixed with it. */
export const AGENT_MCP_SERVER = 'workspace';
