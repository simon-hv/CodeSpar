import { z } from 'zod';

import { LlmProviderKind } from './settings.js';

/**
 * SPEC §6 — the candidate's agent panel. Nothing here carries a secret: provider settings
 * (shared with the coach, debrief and generator) live in settings.ts and the browser only
 * gets the readiness flag below.
 */

/**
 * `chat` = Ask (read tools only, answers only); `edit` = Agent (may also propose edits and run
 * commands, each approved by the candidate). The problem's `agent.mode` is the maximum: the
 * candidate switches between the two in the panel, but a `chat` problem cannot go to `edit`.
 */
export const AgentPanelMode = z.enum(['chat', 'edit']);
export type AgentPanelMode = z.infer<typeof AgentPanelMode>;

/** Clamp a requested mode to the problem's maximum. */
export function clampAgentMode(requested: AgentPanelMode, max: AgentPanelMode): AgentPanelMode {
  return max === 'chat' ? 'chat' : requested;
}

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
  /** Ask/Agent toggle. Applies from the next prompt; a running turn keeps its mode. */
  z.strictObject({ type: z.literal('set_mode'), mode: AgentPanelMode }),
]);
export type AgentClientMessage = z.infer<typeof AgentClientMessage>;

/** Server → client. */
export const AgentServerMessage = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('ready'),
    provider: LlmProviderKind,
    model: z.string(),
    /** The session's current mode (Ask = chat, Agent = edit). */
    mode: AgentPanelMode,
    /** The problem's `agent.mode`: the highest mode the candidate may pick. */
    maxMode: AgentPanelMode,
    /** Same check as `GET /api/settings/status`: false → prompts are refused. */
    providerReady: z.boolean(),
    reason: z.string().optional(),
  }),
  /** The mode changed (this tab or another one on the same session). */
  z.strictObject({ type: z.literal('mode'), mode: AgentPanelMode, maxMode: AgentPanelMode }),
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
