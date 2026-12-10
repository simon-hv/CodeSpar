import { z } from 'zod';
import { AgentPanelMode } from './agent.js';
import { ProblemId } from './problem.js';
import { FileChangeKind, RunCommandName, SessionEndReason } from './session.js';

/**
 * Session event log (SPEC §5): one JSON object per line in `data/sessions/<id>/events.jsonl`.
 * This log is the coach's only input. Server code appends with `logEvent(sessionId, event)`;
 * `ts` is added by the logger.
 *
 * Adding an event type: add a member to `SessionEventBody` (and to `ClientEventBody` only if the
 * browser may report it).
 */

const text = z.string();

export const SessionEventBody = z.discriminatedUnion('type', [
  // ---- lifecycle ----
  z.object({ type: z.literal('session_start'), problemId: ProblemId, image: z.string() }),
  z.object({ type: z.literal('session_end'), reason: SessionEndReason }),

  // ---- files ----
  z.object({ type: z.literal('file_opened'), path: text }),
  /** Saved through the file API. `diff` is a unified diff vs the previous content. */
  z.object({
    type: z.literal('file_saved'),
    path: text,
    source: z.enum(['editor', 'agent']),
    created: z.boolean(),
    diff: text,
    /** True when the diff was cut to keep the log small. */
    diffTruncated: z.boolean(),
  }),
  /** Changed outside the file API (terminal, tests, agent command), seen by the watcher. */
  z.object({ type: z.literal('file_changed'), path: text, kind: FileChangeKind }),
  z.object({ type: z.literal('brief_opened') }),
  /**
   * Project-wide search from the Search view (logged server-side). Successive searches while
   * typing are coalesced: only the settled query is logged.
   */
  z.object({
    type: z.literal('workspace_search'),
    query: text,
    regex: z.boolean(),
    caseSensitive: z.boolean(),
    wholeWord: z.boolean(),
    files: z.number().int(),
    matches: z.number().int(),
    truncated: z.boolean(),
  }),

  // ---- terminal ----
  /**
   * A command line run in the interactive terminal. `exitCode`/`outputTail` are present when the
   * shell reports them (bash prompt hook); with a plain `sh` only the typed line is known.
   */
  z.object({
    type: z.literal('terminal_command'),
    terminalId: text,
    line: text,
    exitCode: z.number().int().optional(),
    outputTail: text.optional(),
  }),
  z.object({ type: z.literal('terminal_open'), terminalId: text }),
  z.object({ type: z.literal('terminal_close'), terminalId: text }),

  // ---- Run / Test buttons ----
  z.object({
    type: z.literal('run_started'),
    runId: text,
    command: RunCommandName,
    commandLine: text,
  }),
  z.object({
    type: z.literal('run_finished'),
    runId: text,
    command: RunCommandName,
    exitCode: z.number().int().nullable(),
    durationMs: z.number().int(),
    timedOut: z.boolean(),
    cancelled: z.boolean(),
    outputTail: text,
  }),

  // ---- candidate's agent (SPEC §6) ----
  /** `mode`: Ask (`chat`) or Agent (`edit`) at the time of the prompt. */
  z.object({
    type: z.literal('agent_prompt'),
    text,
    openFile: text.optional(),
    mode: AgentPanelMode.optional(),
  }),
  /** The candidate flipped the Ask/Agent toggle in the agent panel. */
  z.object({ type: z.literal('agent_mode_changed'), from: AgentPanelMode, to: AgentPanelMode }),
  /** "New conversation" in the agent panel: later prompts no longer see the earlier ones. */
  z.object({ type: z.literal('agent_conversation_reset') }),
  z.object({ type: z.literal('agent_response'), text }),
  z.object({
    type: z.literal('agent_tool_call'),
    callId: text,
    tool: text,
    input: z.unknown(),
    output: text.optional(),
    isError: z.boolean().optional(),
  }),
  z.object({ type: z.literal('diff_proposed'), proposalId: text, path: text, diff: text }),
  z.object({
    type: z.literal('diff_decided'),
    proposalId: text,
    decision: z.enum(['accepted', 'rejected']),
    /** Time between the proposal being shown and the decision (0 when `auto`). */
    decisionMs: z.number().int(),
    /** Applied by the auto-accept toggle, without the candidate reviewing it first. */
    auto: z.boolean().optional(),
  }),
  /** The candidate clicked Revert on an applied agent edit (the file is restored). */
  z.object({ type: z.literal('diff_reverted'), proposalId: text, path: text }),
  z.object({
    type: z.literal('command_proposed'),
    proposalId: text,
    command: text,
  }),
  z.object({
    type: z.literal('command_decided'),
    proposalId: text,
    decision: z.enum(['approved', 'rejected']),
    decisionMs: z.number().int(),
    /** Run by the auto-run toggle, without the candidate approving it. */
    auto: z.boolean().optional(),
  }),
  /** The candidate flipped the auto-accept toggles (state after the change). */
  z.object({
    type: z.literal('agent_auto_accept_changed'),
    edits: z.boolean(),
    commands: z.boolean(),
  }),

  // ---- coach (SPEC §7) ----
  z.object({
    type: z.literal('coach_hint_requested'),
    /** Pairs the request with its answer in the event log/history. */
    requestId: text,
    question: text.optional(),
  }),
  z.object({
    type: z.literal('coach_hint_given'),
    requestId: text,
    hint: text,
    topic: text.optional(),
    level: z.number().int().optional(),
    bugId: text.optional(),
    /** 'model' = guarded model reply; 'fallback' = every attempt was blocked as a spoiler. */
    source: z.enum(['model', 'fallback']).optional(),
    blocked: z.boolean().optional(),
  }),

  // ---- end-of-session debrief (SPEC §7) ----
  /** Server-side grading run: hidden tests are copied in only for this and removed right after. */
  z.object({
    type: z.literal('debrief_tests_run'),
    phase: z.enum(['visible', 'graded']),
    command: text,
    exitCode: z.number().int().nullable(),
    durationMs: z.number().int(),
    passed: z.boolean(),
    timedOut: z.boolean().optional(),
  }),
]);
export type SessionEventBody = z.infer<typeof SessionEventBody>;
export type SessionEventType = SessionEventBody['type'];

/** A stored line of `events.jsonl`. */
export const SessionEvent = z.intersection(z.object({ ts: z.string() }), SessionEventBody);
export type SessionEvent = SessionEventBody & { ts: string };

/** Events the browser may report via `POST /api/sessions/:id/events` (UI-only actions). */
export const ClientEventBody = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('file_opened'), path: z.string().min(1).max(1024) }),
  z.strictObject({ type: z.literal('brief_opened') }),
]);
export type ClientEventBody = z.infer<typeof ClientEventBody>;
