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

/**
 * Per-session auto-accept switches (Agent mode only; both off by default). `edits`: a
 * `propose_edit` is applied immediately (still shown as a diff, with Revert). `commands`: a
 * `run_command` runs without asking. Held by the server in memory, like the mode.
 */
export const AgentAutoAccept = z.strictObject({ edits: z.boolean(), commands: z.boolean() });
export type AgentAutoAccept = z.infer<typeof AgentAutoAccept>;
export const AUTO_ACCEPT_OFF: AgentAutoAccept = { edits: false, commands: false };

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
  /** Auto-accept toggles; omitted keys keep their value. Applies to the next proposal. */
  z.strictObject({
    type: z.literal('set_auto_accept'),
    edits: z.boolean().optional(),
    commands: z.boolean().optional(),
  }),
  /** Undo an applied agent edit (only while the file still holds the agent's content). */
  z.strictObject({ type: z.literal('revert'), proposalId: z.string().min(1).max(200) }),
  /**
   * "New conversation": clears the model context (provider transcript) and every tab's chat.
   * Refused while a turn is running; mode and auto-accept are kept.
   */
  z.strictObject({ type: z.literal('reset') }),
  /** App-level heartbeat (every ~20 s); the server answers `pong`. Keeps idle proxies open. */
  z.strictObject({ type: z.literal('ping') }),
]);
export type AgentClientMessage = z.infer<typeof AgentClientMessage>;

/**
 * Turn messages carry a per-session `seq` (strictly increasing within one `stream`). The server
 * keeps recent ones; a client reconnecting with `?stream=<id>&since=<seq>` gets those it
 * missed, so a dropped socket loses nothing (SPEC §6, connection resilience).
 */
const seq = { seq: z.number().int().nonnegative().optional() };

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
    autoAccept: AgentAutoAccept,
    /** Same check as `GET /api/settings/status`: false → prompts are refused. */
    providerReady: z.boolean(),
    reason: z.string().optional(),
    /** A turn is in flight (e.g. after a reconnect): the composer stays in "working" state. */
    busy: z.boolean(),
    /** Identifies the server-side message stream (a new one after a server restart). */
    stream: z.string(),
    /** Turn messages with `seq` > this value follow (replayed first, then live). */
    resumeFrom: z.number().int().nonnegative(),
    /** Some missed messages had already left the replay buffer. */
    gap: z.boolean().optional(),
  }),
  z.strictObject({ type: z.literal('pong') }),
  /** The mode changed (this tab or another one on the same session). */
  z.strictObject({
    type: z.literal('mode'),
    mode: AgentPanelMode,
    maxMode: AgentPanelMode,
    ...seq,
  }),
  /** The auto-accept toggles changed (this tab or another one). */
  z.strictObject({ type: z.literal('auto_accept'), autoAccept: AgentAutoAccept, ...seq }),
  z.strictObject({ type: z.literal('text'), delta: z.string(), ...seq }),
  z.strictObject({
    type: z.literal('tool_call'),
    callId: z.string(),
    /** Base tool name (the SDK exposes MCP tools as `mcp__<server>__<name>`). */
    tool: z.string(),
    input: z.unknown(),
    state: z.enum(['running', 'awaiting_approval', 'done', 'error']),
    ...seq,
  }),
  z.strictObject({
    type: z.literal('tool_output'),
    callId: z.string(),
    chunk: z.string(),
    ...seq,
  }),
  z.strictObject({
    type: z.literal('tool_result'),
    callId: z.string(),
    output: z.string(),
    isError: z.boolean(),
    ...seq,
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
    /** Applied/run without asking (auto-accept was on); `approval_resolved` follows at once. */
    autoAccepted: z.boolean().optional(),
    ...seq,
  }),
  z.strictObject({
    type: z.literal('approval_resolved'),
    proposalId: z.string(),
    decision: z.enum(['approved', 'rejected']),
    decisionMs: z.number().int(),
    timedOut: z.boolean().optional(),
    autoAccepted: z.boolean().optional(),
    ...seq,
  }),
  /** Answer to a `revert`: `ok` false → `message` says why (file changed since, created file…). */
  z.strictObject({
    type: z.literal('reverted'),
    proposalId: z.string(),
    ok: z.boolean(),
    message: z.string().optional(),
    ...seq,
  }),
  /**
   * The conversation was reset (this tab or another one): clear the chat. Sequenced, so a
   * resuming socket that missed it replays it before any later turn.
   */
  z.strictObject({ type: z.literal('conversation_reset'), ...seq }),
  z.strictObject({
    type: z.literal('turn_end'),
    stopReason: z.string(),
    ok: z.boolean(),
    ...seq,
  }),
  z.strictObject({
    type: z.literal('error'),
    message: z.string(),
    retryable: z.boolean(),
    ...seq,
  }),
]);
export type AgentServerMessage = z.infer<typeof AgentServerMessage>;

/** Turn messages (sequenced, buffered server-side and replayed on reconnect). */
export type AgentTurnMessage = Exclude<AgentServerMessage, { type: 'ready' | 'pong' }>;

/** The MCP server name used by the Agent SDK; tool names arrive prefixed with it. */
export const AGENT_MCP_SERVER = 'workspace';
