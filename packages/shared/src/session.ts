import { z } from 'zod';
import { ProblemId, PublicProblem } from './problem.js';
import { DebriefSummary } from './axes.js';

/**
 * Session runner API (SPEC §4): sessions, workspace file API, Run/Test streaming, session and
 * terminal WebSocket protocols.
 */

/** 16 lowercase hex chars. Validated on every route, so ids are always safe path segments. */
export const SessionId = z.string().regex(/^[a-f0-9]{16}$/, 'invalid session id');
export type SessionId = z.infer<typeof SessionId>;

export const SessionStatus = z.enum(['running', 'ended']);
export type SessionStatus = z.infer<typeof SessionStatus>;

export const SessionEndReason = z.enum(['user', 'idle', 'timer', 'server_restart', 'error']);
export type SessionEndReason = z.infer<typeof SessionEndReason>;

/**
 * Overtime window offered when the candidate chooses "Keep going" after the timer (SPEC §7):
 * the server reschedules its duration timer for this long instead of ending the session.
 */
export const OVERTIME_MINUTES = 15;

/** `POST /api/sessions` */
export const CreateSessionRequest = z.strictObject({ problemId: ProblemId });
export type CreateSessionRequest = z.infer<typeof CreateSessionRequest>;

/** Public view of a session (no host paths, no container ids). */
export const SessionInfo = z.strictObject({
  id: SessionId,
  problemId: ProblemId,
  status: SessionStatus,
  createdAt: z.string(),
  endedAt: z.string().optional(),
  endReason: SessionEndReason.optional(),
  /**
   * SPEC §7 overtime: when the candidate chose "Keep going", the new deadline the server
   * rescheduled its duration timer to. Absent while the session runs to its manifest deadline.
   */
  overtimeUntil: z.string().optional(),
  /** SPEC §7 debrief summary, once the session ended and a report exists (public scores). */
  debrief: DebriefSummary.optional(),
  problem: PublicProblem.optional(),
});
export type SessionInfo = z.infer<typeof SessionInfo>;

/** `POST /api/sessions`, `GET /api/sessions/:id`, `POST /api/sessions/:id/end` */
export const SessionResponse = z.strictObject({ session: SessionInfo });
export type SessionResponse = z.infer<typeof SessionResponse>;

/** `GET /api/sessions` */
export const SessionListResponse = z.strictObject({ sessions: z.array(SessionInfo) });
export type SessionListResponse = z.infer<typeof SessionListResponse>;

// ---------------------------------------------------------------------------------------------
// Workspace files
// ---------------------------------------------------------------------------------------------

/**
 * Workspace-relative POSIX path. This is only a shape check; the server additionally resolves
 * it against the workspace root and refuses symlinks (see `apps/server/src/sessions/paths.ts`).
 */
export const WorkspacePath = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (p) =>
      !p.startsWith('/') &&
      !p.includes('\\') &&
      !p.includes('\0') &&
      p.split('/').every((seg) => seg !== '..' && seg !== '.' && seg !== ''),
    'must be a relative path without "..", "." or empty segments',
  );
export type WorkspacePath = z.infer<typeof WorkspacePath>;

export const FileEntry = z.strictObject({
  path: z.string(),
  type: z.enum(['file', 'dir']),
  /** Bytes, files only. */
  size: z.number().int().optional(),
});
export type FileEntry = z.infer<typeof FileEntry>;

/**
 * `GET /api/sessions/:id/files` — flat list in depth-first order (alphabetical per directory,
 * each dir right before its children); symlinks and ignored dirs (node_modules, caches) omitted.
 */
export const FileTreeResponse = z.strictObject({
  entries: z.array(FileEntry),
  truncated: z.boolean(),
});
export type FileTreeResponse = z.infer<typeof FileTreeResponse>;

/** `GET /api/sessions/:id/files/content?path=…` */
export const FileContentResponse = z.strictObject({ path: z.string(), content: z.string() });
export type FileContentResponse = z.infer<typeof FileContentResponse>;

/**
 * `GET /api/sessions/:id/baseline?path=` — the file as it was at session start (the problem's
 * public `workspace/`), for the editor's change markers. `content: null` = not in the baseline
 * (a new file).
 */
export const BaselineResponse = z.strictObject({
  path: z.string(),
  content: z.string().nullable(),
});
export type BaselineResponse = z.infer<typeof BaselineResponse>;

/** `PUT /api/sessions/:id/files/content` */
export const FileWriteRequest = z.strictObject({
  path: WorkspacePath,
  content: z.string().max(2 * 1024 * 1024),
});
export type FileWriteRequest = z.infer<typeof FileWriteRequest>;

export const FileWriteResponse = z.strictObject({ path: z.string(), size: z.number().int() });
export type FileWriteResponse = z.infer<typeof FileWriteResponse>;

// ---- workspace search (VS Code style "Search" view) ----

/** Query-string booleans: only "1"/"true" mean true; absent or anything else means false. */
const queryFlag = z
  .string()
  .optional()
  .transform((v: string | undefined) => v === '1' || v === 'true');

/** `GET /api/sessions/:id/search?q=&regex=&caseSensitive=&wholeWord=` */
export const SearchQuery = z.object({
  q: z.string().min(1).max(500),
  regex: queryFlag,
  caseSensitive: queryFlag,
  wholeWord: queryFlag,
});
export type SearchQuery = z.infer<typeof SearchQuery>;

export const SearchMatch = z.strictObject({
  /** 1-based line and column (UTF-16 code units, like Monaco). */
  line: z.number().int(),
  column: z.number().int(),
  /** Match length in UTF-16 code units (clipped to the line). */
  length: z.number().int(),
  /** A window of the line around the match (long lines are cut). */
  preview: z.string(),
  /** Offset of the match inside `preview`. */
  previewStart: z.number().int(),
});
export type SearchMatch = z.infer<typeof SearchMatch>;

export const SearchFileResult = z.strictObject({
  path: z.string(),
  matches: z.array(SearchMatch),
});
export type SearchFileResult = z.infer<typeof SearchFileResult>;

export const SearchResponse = z.strictObject({
  files: z.array(SearchFileResult),
  /** Matches returned (≤ the cap). */
  totalMatches: z.number().int(),
  /** A cap was hit (matches, files scanned, time budget): results are incomplete. */
  truncated: z.boolean(),
});
export type SearchResponse = z.infer<typeof SearchResponse>;

// ---------------------------------------------------------------------------------------------
// Run / Test
// ---------------------------------------------------------------------------------------------

export const RunCommandName = z.enum(['test', 'run']);
export type RunCommandName = z.infer<typeof RunCommandName>;

/** `POST /api/sessions/:id/run` — response is NDJSON, one `RunStreamMessage` per line. */
export const RunRequest = z.strictObject({ command: RunCommandName });
export type RunRequest = z.infer<typeof RunRequest>;

export const RunStreamMessage = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('start'), command: RunCommandName, commandLine: z.string() }),
  z.strictObject({ type: z.literal('output'), data: z.string() }),
  z.strictObject({
    type: z.literal('exit'),
    exitCode: z.number().int().nullable(),
    durationMs: z.number().int(),
    timedOut: z.boolean(),
    cancelled: z.boolean(),
  }),
  z.strictObject({ type: z.literal('error'), message: z.string() }),
]);
export type RunStreamMessage = z.infer<typeof RunStreamMessage>;

// ---------------------------------------------------------------------------------------------
// WebSockets
// ---------------------------------------------------------------------------------------------

export const FileChangeKind = z.enum(['created', 'changed', 'deleted']);
export type FileChangeKind = z.infer<typeof FileChangeKind>;

/** Server → client on `/ws/sessions/:id` (JSON text frames). */
export const SessionWsMessage = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('hello'), session: SessionInfo }),
  z.strictObject({
    type: z.literal('file_changed'),
    path: z.string(),
    kind: FileChangeKind,
    isDir: z.boolean(),
  }),
  z.strictObject({ type: z.literal('session_ended'), reason: SessionEndReason }),
]);
export type SessionWsMessage = z.infer<typeof SessionWsMessage>;

/** Client → server on `/ws/sessions/:id/terminal` (JSON text frames). */
export const TerminalClientMessage = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('input'), data: z.string().max(64 * 1024) }),
  z.strictObject({
    type: z.literal('resize'),
    cols: z.number().int().min(1).max(1000),
    rows: z.number().int().min(1).max(1000),
  }),
]);
export type TerminalClientMessage = z.infer<typeof TerminalClientMessage>;

/** Server → client on `/ws/sessions/:id/terminal` (JSON text frames). */
export const TerminalServerMessage = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('output'), data: z.string() }),
  z.strictObject({ type: z.literal('exit'), exitCode: z.number().int().nullable() }),
  z.strictObject({ type: z.literal('error'), message: z.string() }),
]);
export type TerminalServerMessage = z.infer<typeof TerminalServerMessage>;
