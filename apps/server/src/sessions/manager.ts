import { createHash, randomBytes } from 'node:crypto';
import { cp, lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import {
  SessionId,
  OVERTIME_MINUTES,
  debriefSummary,
  DebriefSummary,
  toPublicProblem,
  type DebriefReport,
  type RunCommandName,
  type RunStreamMessage,
  type SessionEndReason,
  type AgentPanelMode,
  type SessionEvent,
  type SessionEventBody,
  type SearchResponse,
  type SessionInfo,
  type SessionWsMessage,
  type TerminalServerMessage,
} from '@codespar/shared';
import { z } from 'zod';
import { instanceDataDir } from '../hostPaths.js';
import {
  REPO_ROOT,
  defaultProblemRoots,
  loadProblems,
  type LoadedProblem,
  type ProblemRoot,
} from '../problems/loader.js';
import { dockerBackend, type ContainerBackend } from './backend.js';
import { GIT_BASELINE_SCRIPT, newRunId, runWrapper } from './container.js';
import { EventLog, fileDiff } from './eventLog.js';
import {
  IGNORED_DIRS,
  listWorkspace,
  readWorkspaceFileIfExists,
  writeWorkspaceFile,
} from './paths.js';
import {
  BASH_PROMPT_COMMAND,
  CommandTracker,
  KeystrokeLineTracker,
  PromptMarkerParser,
  TailBuffer,
  outputTail,
} from './terminalLog.js';
import { searchWorkspace, type SearchOptions } from './search.js';
import { WorkspaceWatcher, type WorkspaceChange } from './watcher.js';

export class SessionError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 404 | 409 | 429 | 500,
  ) {
    super(message);
  }
}

export interface SessionManagerOptions {
  /** Defaults to `<repo>/data` (MOCK_CODING_DATA_DIR overrides). */
  dataDir?: string;
  problemRoots?: ProblemRoot[];
  backend?: ContainerBackend;
  /** End a session after this long without activity. Default 30 min. */
  idleTtlMs?: number;
  /** How often idle sessions are swept. Default 60 s. */
  sweepIntervalMs?: number;
  /** Hard override for the per-session duration timer (tests). Defaults to the manifest. */
  sessionTimerMs?: number;
  /** SPEC §7 debrief: runs before the container is stopped on End/timer. */
  debrief?: DebriefRunner;
  /** Per-command timeouts for Run/Test. */
  runTimeoutMs?: Partial<Record<RunCommandName, number>>;
  maxTerminals?: number;
  log?: { warn: (obj: object, msg: string) => void; info: (obj: object, msg: string) => void };
}

/** Persisted to `data/sessions/<id>/session.json` (server-side only). */
const SessionMeta = z.object({
  id: SessionId,
  problemId: z.string(),
  image: z.string(),
  containerId: z.string().optional(),
  createdAt: z.string(),
  status: z.enum(['starting', 'running', 'ended']),
  endedAt: z.string().optional(),
  endReason: z.enum(['user', 'idle', 'timer', 'server_restart', 'error']).optional(),
  /** SPEC §7 overtime: the deadline the duration timer was rescheduled to (while running). */
  overtimeUntil: z.string().optional(),
  /** SPEC §7 debrief summary, set once report.json has been written. */
  debrief: DebriefSummary.optional(),
});
type SessionMeta = z.infer<typeof SessionMeta>;

interface Session {
  meta: SessionMeta;
  problem: LoadedProblem;
  dir: string;
  workspaceDir: string;
  containerId: string;
  log: EventLog;
  watcher: WorkspaceWatcher;
  lastActivity: number;
  listeners: Set<(msg: SessionWsMessage) => void>;
  terminals: Set<() => void>;
  runs: Map<string, () => Promise<void>>;
  /** Fires when the candidate's time is up; ends the session with reason 'timer'. */
  timer: NodeJS.Timeout | undefined;
  /**
   * Set from the start of an end/debrief until the session is removed: the container is being
   * graded (hidden tests live in the workspace at that moment) and must not be read or written
   * through the candidate-facing API or agent.
   */
  sealed: boolean;
  /** path → expiry: recent writes through the file API (not re-logged as external changes). */
  apiWrites: Map<string, number>;
  /** Last workspace search, logged once no other search follows within the settle delay. */
  pendingSearch?: { event: SessionEventBody & { type: 'workspace_search' }; timer: NodeJS.Timeout };
}

/** Searches closer together than this are typing/refining: only the last one is logged. */
const SEARCH_LOG_SETTLE_MS = 1500;

const DEFAULT_RUN_TIMEOUT: Record<RunCommandName, number> = { test: 10 * 60_000, run: 30 * 60_000 };

export interface CapturedRun {
  exitCode: number | null;
  durationMs: number;
  /** ANSI-stripped output tail, at most `maxOutput` chars. */
  output: string;
  truncated: boolean;
  timedOut: boolean;
  error?: string;
}

/** Server-side debrief runner (SPEC §7): produces the report before the container stops. */
export interface DebriefRunner {
  run(sessionId: string, endReason: SessionEndReason): Promise<DebriefReport>;
}

export class SessionManager {
  readonly dataDir: string;
  readonly sessionsDir: string;
  /** Label value scoping orphan reaping to this data dir. */
  readonly instance: string;
  private readonly roots: ProblemRoot[];
  private readonly backend: ContainerBackend;
  private readonly idleTtlMs: number;
  private readonly runTimeoutMs: Record<RunCommandName, number>;
  private readonly maxTerminals: number;
  private debrief?: DebriefRunner;
  private readonly sessionTimerMs?: number;
  private readonly sessions = new Map<string, Session>();
  /** End requests in flight (timer + End click must not run the debrief twice). */
  private readonly ending = new Map<string, Promise<SessionInfo>>();
  private readonly sweepTimer: NodeJS.Timeout;
  private readonly log: NonNullable<SessionManagerOptions['log']>;

  constructor(opts: SessionManagerOptions = {}) {
    this.dataDir = path.resolve(
      opts.dataDir ?? process.env.MOCK_CODING_DATA_DIR ?? path.join(REPO_ROOT, 'data'),
    );
    this.sessionsDir = path.join(this.dataDir, 'sessions');
    // Hash of the data dir as the host sees it: in Docker every clone's data dir is `/app/data`
    // inside its own container, so two CodeSpar containers must not share an instance label
    // (each would reap the other's sessions at startup).
    this.instance = createHash('sha256')
      .update(instanceDataDir(this.dataDir))
      .digest('hex')
      .slice(0, 12);
    this.roots = opts.problemRoots ?? defaultProblemRoots();
    this.backend = opts.backend ?? dockerBackend;
    this.idleTtlMs = opts.idleTtlMs ?? Number(process.env.SESSION_IDLE_TTL_MS ?? 30 * 60_000);
    this.runTimeoutMs = { ...DEFAULT_RUN_TIMEOUT, ...opts.runTimeoutMs };
    this.maxTerminals = opts.maxTerminals ?? 4;
    this.debrief = opts.debrief;
    this.sessionTimerMs = opts.sessionTimerMs;
    this.log = opts.log ?? { warn: () => undefined, info: () => undefined };
    this.sweepTimer = setInterval(() => void this.sweepIdle(), opts.sweepIntervalMs ?? 60_000);
    this.sweepTimer.unref();
  }

  // ---------------------------------------------------------------- lifecycle

  async create(problemId: string): Promise<SessionInfo> {
    const problem = (await loadProblems(this.roots)).problems.get(problemId);
    if (!problem) throw new SessionError('problem not found', 404);

    const id = randomBytes(8).toString('hex');
    const dir = path.join(this.sessionsDir, id);
    const workspaceDir = path.join(dir, 'workspace');
    await mkdir(this.sessionsDir, { recursive: true, mode: 0o700 });
    await mkdir(dir, { mode: 0o700 });
    let containerId: string | undefined;
    try {
      // Only `workspace/` is copied: hidden/ and the manifest never reach the session dir.
      await copyWorkspace(path.join(problem.dir, 'workspace'), workspaceDir);
      const image = await this.backend.buildImage(problem);
      const meta: SessionMeta = {
        id,
        problemId,
        image,
        createdAt: new Date().toISOString(),
        status: 'starting',
      };
      await this.saveMeta(dir, meta);
      containerId = await this.backend.start({
        sessionId: id,
        instance: this.instance,
        image,
        workspaceDir,
        network: problem.manifest.runtime.network,
      });
      meta.containerId = containerId;
      await this.gitBaseline(id, containerId);
      meta.status = 'running';
      await this.saveMeta(dir, meta);

      const session: Session = {
        meta,
        problem,
        dir,
        workspaceDir,
        containerId,
        log: new EventLog(dir),
        watcher: undefined as unknown as WorkspaceWatcher,
        lastActivity: Date.now(),
        listeners: new Set(),
        terminals: new Set(),
        runs: new Map(),
        apiWrites: new Map(),
        timer: undefined,
        sealed: false,
      };
      session.watcher = new WorkspaceWatcher(workspaceDir, (c) =>
        this.onWorkspaceChange(session, c),
      );
      const { entries } = await listWorkspace(workspaceDir);
      session.watcher.start(entries.map((e) => e.path));
      this.sessions.set(id, session);
      // The candidate's time is over: end (with debrief) even if they never click End.
      session.timer = setTimeout(
        () => {
          void this.end(id, 'timer').catch(() => undefined);
        },
        this.sessionTimerMs ?? problem.manifest.duration_minutes * 60_000,
      );
      session.timer.unref();
      await session.log.append({ type: 'session_start', problemId, image });
      return this.toInfo(meta, problem);
    } catch (err) {
      if (containerId) await this.backend.remove(containerId).catch(() => undefined);
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      throw err;
    }
  }

  /**
   * SPEC §4: makes /workspace a git repo with one `baseline` commit of the public workspace, before
   * the candidate or the agent can touch it. Best effort: a failure only costs the repo (logged).
   */
  private async gitBaseline(sessionId: string, containerId: string): Promise<void> {
    let output = '';
    try {
      const handle = await this.backend.execStream(
        containerId,
        ['sh', '-c', GIT_BASELINE_SCRIPT],
        [],
        (s) => (output += s),
      );
      const code = await handle.done;
      if (code !== 0)
        this.log.warn({ sessionId, code, output: output.slice(-2000) }, 'git baseline failed');
    } catch (err) {
      this.log.warn({ sessionId, err }, 'git baseline failed');
    }
  }

  async end(
    id: string,
    reason: SessionEndReason,
    opts: { debrief?: boolean } = {},
  ): Promise<SessionInfo> {
    const inflight = this.ending.get(id);
    if (inflight) return inflight;
    const run = this.endOnce(id, reason, opts);
    this.ending.set(id, run);
    try {
      return await run;
    } finally {
      this.ending.delete(id);
    }
  }

  /**
   * SPEC §7 overtime: keeps a running session alive by rescheduling the duration timer for a
   * fresh window (the client's "Keep going" calls this). Ends on the new deadline with reason
   * 'timer' and a debrief, exactly like an unextended session. Fractional windows are accepted
   * for tests/tuning; the HTTP route only exposes whole minutes.
   */
  async extend(id: string, minutes = OVERTIME_MINUTES): Promise<SessionInfo> {
    const session = this.sessions.get(id);
    if (!session) throw new SessionError('session not found or ended', 404);
    if (session.meta.status !== 'running') throw new SessionError('session is not running', 409);
    // An end (timer/End) is in flight: don't reschedule a timer that is about to end the session.
    if (this.ending.has(id)) throw new SessionError('session is ending', 409);
    const ms = Math.max(0.1, minutes) * 60_000;
    if (session.timer) clearTimeout(session.timer);
    const deadline = Date.now() + ms;
    session.timer = setTimeout(() => {
      void this.end(id, 'timer').catch(() => undefined);
    }, ms);
    session.timer.unref();
    session.meta.overtimeUntil = new Date(deadline).toISOString();
    await this.saveMeta(session.dir, session.meta);
    this.log.info(
      { sessionId: id, overtimeUntil: session.meta.overtimeUntil },
      'overtime extended',
    );
    return this.toInfo(session.meta, session.problem);
  }

  private async endOnce(
    id: string,
    reason: SessionEndReason,
    opts: { debrief?: boolean },
  ): Promise<SessionInfo> {
    const session = this.sessions.get(id);
    if (!session) {
      const info = await this.info(id);
      if (info.status === 'ended') return info;
      throw new SessionError('session not found', 404);
    }
    if (session.meta.status === 'ended') return this.toInfo(session.meta, session.problem);

    // SPEC §7: seal the workspace before anything else — from here on the hidden tests (copied
    // by the grading step) are neither readable nor writable through the candidate API/agent,
    // and the candidate's terminal/runs are closed.
    session.sealed = true;

    this.flushSearchLog(session);
    if (session.timer) clearTimeout(session.timer);
    session.watcher.close();
    for (const close of session.terminals) close();
    await Promise.all([...session.runs.values()].map((cancel) => cancel().catch(() => undefined)));

    // SPEC §7: grade + debrief while the container is still running, persist report.json, and
    // only then stop the container. A coach/provider failure must not block the end: it lands
    // in an explicit "unavailable" report.
    let debrief: DebriefSummary | undefined;
    if (opts.debrief !== false && (reason === 'user' || reason === 'timer') && this.debrief) {
      try {
        const report = await this.debrief.run(id, reason);
        debrief = debriefSummary(report);
        this.log.info({ sessionId: id, status: report.status }, 'debrief written');
      } catch (err) {
        this.log.warn({ err, sessionId: id, reason }, 'debrief failed');
        debrief = {
          available: false,
          generatedAt: new Date().toISOString(),
          error: err instanceof Error ? err.message : String(err),
        };
      }
      session.meta.debrief = debrief;
      await this.saveMeta(session.dir, session.meta);
    }

    this.sessions.delete(id);
    await this.backend.remove(session.containerId).catch((err: unknown) => {
      this.log.warn({ err, sessionId: id }, 'failed to remove session container');
    });
    session.meta.status = 'ended';
    session.meta.endedAt = new Date().toISOString();
    session.meta.endReason = reason;
    session.meta.overtimeUntil = undefined;
    if (debrief) session.meta.debrief = debrief;
    await session.log.append({ type: 'session_end', reason });
    await this.saveMeta(session.dir, session.meta);
    for (const listener of session.listeners) listener({ type: 'session_ended', reason });
    session.listeners.clear();
    return this.toInfo(session.meta, session.problem);
  }

  /**
   * Startup: remove every session container labelled for this data dir (the server lost their
   * state) and mark sessions still `running` on disk as ended.
   */
  async reapOrphans(): Promise<{ containers: number; sessions: number }> {
    let containers = 0;
    let sessions = 0;
    for (const c of await this.backend.listSessionContainers(this.instance)) {
      if (this.sessions.has(c.sessionId)) continue;
      await this.backend.remove(c.id).catch(() => undefined);
      containers++;
    }
    for (const meta of await this.readAllMeta()) {
      if (meta.status === 'ended' || this.sessions.has(meta.id)) continue;
      const dir = path.join(this.sessionsDir, meta.id);
      meta.status = 'ended';
      meta.endedAt = new Date().toISOString();
      meta.endReason = 'server_restart';
      await new EventLog(dir).append({ type: 'session_end', reason: 'server_restart' });
      await this.saveMeta(dir, meta);
      sessions++;
    }
    if (containers || sessions) this.log.info({ containers, sessions }, 'reaped orphan sessions');
    return { containers, sessions };
  }

  /** Stops timers; ends every live session (containers removed). */
  async close(): Promise<void> {
    clearInterval(this.sweepTimer);
    await Promise.all(
      [...this.sessions.keys()].map((id) => this.end(id, 'server_restart').catch(() => undefined)),
    );
  }

  async sweepIdle(now = Date.now()): Promise<string[]> {
    const ended: string[] = [];
    for (const s of [...this.sessions.values()]) {
      if (now - s.lastActivity > this.idleTtlMs) {
        await this.end(s.meta.id, 'idle').catch(() => undefined);
        ended.push(s.meta.id);
      }
    }
    return ended;
  }

  // ---------------------------------------------------------------- queries

  /** Running session, or throws 404 (ended / unknown) — and marks it active. */
  live(id: string): Session {
    const session = SessionId.safeParse(id).success ? this.sessions.get(id) : undefined;
    if (!session) throw new SessionError('session not found or ended', 404);
    session.lastActivity = Date.now();
    return session;
  }

  /**
   * The same session, but only while the candidate may still use it. From the start of an
   * end/debrief the manager seals the workspace (hidden tests are copied in for grading) and
   * every candidate-facing entry point — files (read/write), runs and the agent — gets 409.
   */
  livePublic(id: string): Session {
    const session = this.live(id);
    if (session.sealed) throw new SessionError('session is being ended', 409);
    return session;
  }

  /**
   * The problem's public `workspace/` a running session was copied from (its baseline for the
   * editor's change markers). Refused while sealed, like every candidate-facing read.
   */
  baselineDir(id: string): string {
    return path.join(this.livePublic(id).problem.dir, 'workspace');
  }

  /** Server-side only: whether the session is sealed by an in-flight end/debrief. */
  isSealed(id: string): boolean {
    return this.sessions.get(id)?.sealed ?? false;
  }

  /**
   * Runtime for the candidate-facing agent (the WS and its tools). Refused while sealed so a
   * prompt cannot read the hidden tests that are being graded. Internal server flows (the
   * debrief) keep using `runtime`.
   */
  agentRuntime(id: string): { workspaceDir: string; containerId: string; mode: AgentPanelMode } {
    const session = this.live(id);
    if (session.sealed) throw new SessionError('session is being ended', 409);
    return {
      workspaceDir: session.workspaceDir,
      containerId: session.containerId,
      mode: session.problem.manifest.agent.mode,
    };
  }

  async info(id: string): Promise<SessionInfo> {
    if (!SessionId.safeParse(id).success) throw new SessionError('session not found', 404);
    const live = this.sessions.get(id);
    if (live) return this.toInfo(live.meta, live.problem);
    const meta = await this.readMeta(path.join(this.sessionsDir, id));
    if (!meta) throw new SessionError('session not found', 404);
    const problem = (await loadProblems(this.roots)).problems.get(meta.problemId);
    return this.toInfo(meta, problem);
  }

  async list(): Promise<SessionInfo[]> {
    const problems = (await loadProblems(this.roots)).problems;
    const metas = await this.readAllMeta();
    return metas
      .map((m) => this.toInfo(this.sessions.get(m.id)?.meta ?? m, problems.get(m.problemId)))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** Server-side only: host path of the session workspace (for the agent/coach modules). */
  workspaceDir(id: string): string {
    return this.live(id).workspaceDir;
  }

  /**
   * Runs a manifest command to completion without streaming it to the browser or logging a run
   * event. Used by the end-of-session debrief to grade the workspace (visible, then hidden).
   */
  async execCaptured(
    id: string,
    commandLine: string,
    opts: { timeoutMs?: number; maxOutput?: number } = {},
  ): Promise<CapturedRun> {
    const session = this.live(id);
    const max = opts.maxOutput ?? 20_000;
    const tail = new TailBuffer(max * 2);
    const started = Date.now();
    const runId = newRunId();
    const timer = setTimeout(() => {
      timedOut = true;
      void this.backend.killRun(session.containerId, runId);
    }, opts.timeoutMs ?? this.runTimeoutMs.test);
    let timedOut = false;
    let exitCode: number | null = null;
    let error: string | undefined;
    try {
      const handle = await this.backend.execStream(
        session.containerId,
        runWrapper(runId),
        [`MC_CMD=${commandLine}`, 'CI=1', 'HOME=/tmp'],
        (data) => {
          session.lastActivity = Date.now();
          tail.push(data);
        },
      );
      exitCode = await handle.done;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      clearTimeout(timer);
    }
    const raw = tail.value();
    return {
      exitCode,
      durationMs: Date.now() - started,
      output: outputTail(raw, max),
      truncated: raw.length > max,
      timedOut,
      ...(error ? { error } : {}),
    };
  }

  /** Server-side only: the loaded problem (hidden data!) of a session. */
  problemOf(id: string): LoadedProblem {
    return this.live(id).problem;
  }

  /** Server-side only: the loaded problem of an ended session (for reports/reveal). */
  async problemById(id: string): Promise<LoadedProblem> {
    const meta = await this.readMeta(path.join(this.sessionsDir, id));
    if (!meta) throw new SessionError('session not found', 404);
    const problem = (await loadProblems(this.roots)).problems.get(meta.problemId);
    if (!problem) throw new SessionError('problem not found', 404);
    return problem;
  }

  /** Attaches the debrief runner (app wiring: the service needs the manager and vice versa). */
  setDebrief(runner: DebriefRunner): void {
    this.debrief = runner;
  }

  /** Server-side only: ids of live sessions (for the coach observer). */
  liveIds(): string[] {
    return [...this.sessions.keys()];
  }

  /** Server-side only: the session directory (live or ended; 404 if unknown). */
  async sessionDir(id: string): Promise<string> {
    const live = this.sessions.get(id);
    if (live) return live.dir;
    if (!SessionId.safeParse(id).success) throw new SessionError('session not found', 404);
    const dir = path.join(this.sessionsDir, id);
    if (!(await this.readMeta(dir))) throw new SessionError('session not found', 404);
    return dir;
  }

  /** Server-side only: what the agent tools need for a live session. */
  runtime(id: string): { workspaceDir: string; containerId: string; mode: AgentPanelMode } {
    const session = this.live(id);
    return {
      workspaceDir: session.workspaceDir,
      containerId: session.containerId,
      mode: session.problem.manifest.agent.mode,
    };
  }

  // ---------------------------------------------------------------- event log

  /** Appends a typed event to the session's `events.jsonl`. Works for live sessions only. */
  logEvent(id: string, body: SessionEventBody): Promise<SessionEvent> {
    return this.live(id).log.append(body);
  }

  subscribe(id: string, listener: (msg: SessionWsMessage) => void): () => void {
    const session = this.live(id);
    session.listeners.add(listener);
    return () => session.listeners.delete(listener);
  }

  // ---------------------------------------------------------------- files

  async writeFile(
    id: string,
    rel: unknown,
    content: string,
    source: 'editor' | 'agent' = 'editor',
  ): Promise<{ rel: string; size: number }> {
    const session = this.livePublic(id);
    const before =
      typeof rel === 'string'
        ? await readWorkspaceFileIfExists(session.workspaceDir, rel).catch(() => null)
        : null;
    const res = await writeWorkspaceFile(session.workspaceDir, rel, content);
    session.apiWrites.set(res.rel, Date.now() + 2000);
    session.watcher.markKnown(res.rel);
    if (before !== content) {
      const { diff, diffTruncated } = fileDiff(res.rel, res.created ? null : before, content);
      await session.log.append({
        type: 'file_saved',
        path: res.rel,
        source,
        created: res.created,
        diff,
        diffTruncated,
      });
    }
    return { rel: res.rel, size: res.size };
  }

  /**
   * Search view (VS Code style): searches the workspace through the same path-safe helpers as
   * the file API. Refused while sealed, and re-checked afterwards: if an end started during the
   * search, hidden tests may have been copied in, so the results are dropped (409).
   */
  async search(id: string, opts: SearchOptions): Promise<SearchResponse> {
    const session = this.livePublic(id);
    const result = await searchWorkspace(session.workspaceDir, opts);
    if (session.sealed) throw new SessionError('session is being ended', 409);
    if (session.pendingSearch) clearTimeout(session.pendingSearch.timer);
    const timer = setTimeout(() => this.flushSearchLog(session), SEARCH_LOG_SETTLE_MS);
    timer.unref();
    session.pendingSearch = {
      timer,
      event: {
        type: 'workspace_search',
        query: opts.query,
        regex: opts.regex,
        caseSensitive: opts.caseSensitive,
        wholeWord: opts.wholeWord,
        files: result.files.length,
        matches: result.totalMatches,
        truncated: result.truncated,
      },
    };
    return result;
  }

  private flushSearchLog(session: Session): void {
    const pending = session.pendingSearch;
    if (!pending) return;
    clearTimeout(pending.timer);
    session.pendingSearch = undefined;
    void session.log.append(pending.event).catch(() => undefined);
  }

  private onWorkspaceChange(session: Session, change: WorkspaceChange): void {
    for (const listener of session.listeners) listener({ type: 'file_changed', ...change });
    if (change.isDir) return;
    const until = session.apiWrites.get(change.path);
    if (until !== undefined) {
      if (until > Date.now() && change.kind !== 'deleted') return;
      session.apiWrites.delete(change.path);
    }
    void session.log
      .append({ type: 'file_changed', path: change.path, kind: change.kind })
      .catch(() => undefined);
  }

  // ---------------------------------------------------------------- Run / Test

  /**
   * Runs a manifest command in a new exec and streams messages. A new run cancels any run still
   * going in this session. Abort `signal` to cancel (e.g. the HTTP client went away).
   */
  async run(
    id: string,
    command: RunCommandName,
    send: (msg: RunStreamMessage) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const session = this.livePublic(id);
    const commandLine = session.problem.manifest.commands[command];
    if (!commandLine) throw new SessionError(`no "${command}" command for this problem`, 400);
    await Promise.all([...session.runs.values()].map((cancel) => cancel().catch(() => undefined)));

    const runId = newRunId();
    const started = Date.now();
    const tail = new TailBuffer(8000);
    let timedOut = false;
    let cancelled = false;
    let killing: Promise<void> | undefined;
    const kill = () => (killing ??= this.backend.killRun(session.containerId, runId));
    session.runs.set(runId, async () => {
      cancelled = true;
      await kill();
    });

    await session.log.append({ type: 'run_started', runId, command, commandLine });
    send({ type: 'start', command, commandLine });
    const timer = setTimeout(() => {
      timedOut = true;
      void kill();
    }, this.runTimeoutMs[command]);
    const onAbort = () => {
      cancelled = true;
      void kill();
    };
    signal?.addEventListener('abort', onAbort);
    let exitCode: number | null = null;
    try {
      const handle = await this.backend.execStream(
        session.containerId,
        runWrapper(runId),
        [`MC_CMD=${commandLine}`, 'CI=1', 'HOME=/tmp'],
        (data) => {
          session.lastActivity = Date.now();
          tail.push(data);
          send({ type: 'output', data });
        },
      );
      exitCode = await handle.done;
    } catch (err) {
      send({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      session.runs.delete(runId);
    }
    const durationMs = Date.now() - started;
    send({ type: 'exit', exitCode, durationMs, timedOut, cancelled });
    await session.log
      .append({
        type: 'run_finished',
        runId,
        command,
        exitCode,
        durationMs,
        timedOut,
        cancelled,
        outputTail: outputTail(tail.value(), 3000),
      })
      .catch(() => undefined);
  }

  // ---------------------------------------------------------------- terminal

  /**
   * Opens an interactive shell (TTY exec) and wires it to `send`. Returns handlers for client
   * input/resize and `close`. Commands are logged as `terminal_command` events.
   */
  async openTerminal(
    id: string,
    size: { cols: number; rows: number },
    send: (msg: TerminalServerMessage) => void,
  ): Promise<{
    input(data: string): void;
    resize(cols: number, rows: number): void;
    close(): void;
  }> {
    const session = this.livePublic(id);
    if (session.terminals.size >= this.maxTerminals)
      throw new SessionError('too many terminals', 429);
    const terminalId = randomBytes(4).toString('hex');
    const tty = await this.backend.execTty(
      session.containerId,
      [
        'sh',
        '-c',
        'if command -v bash >/dev/null 2>&1; then exec bash --norc --noprofile -i; else exec sh -i; fi',
      ],
      [
        'TERM=xterm-256color',
        'LANG=C.UTF-8',
        'HOME=/tmp',
        'HISTFILE=/tmp/.mc_bash_history',
        'PS1=\\w \\$ ',
        `PROMPT_COMMAND=${BASH_PROMPT_COMMAND}`,
      ],
      size,
    );
    const decoder = new StringDecoder('utf8');
    const parser = new PromptMarkerParser();
    const commands = new CommandTracker();
    const keystrokes = new KeystrokeLineTracker();
    let markerSeen = false;
    let closed = false;
    const logCommand = (line: string, exitCode?: number, tail?: string) => {
      void session.log
        .append({
          type: 'terminal_command',
          terminalId,
          line,
          ...(exitCode !== undefined ? { exitCode } : {}),
          ...(tail !== undefined ? { outputTail: tail } : {}),
        })
        .catch(() => undefined);
    };

    tty.stream.on('data', (buf: Buffer) => {
      let text = '';
      for (const seg of parser.feed(decoder.write(buf))) {
        if (seg.kind === 'text') {
          text += seg.data;
          commands.text(seg.data);
        } else {
          markerSeen = true;
          const cmd = commands.marker(seg.marker);
          if (cmd) logCommand(cmd.line, cmd.exitCode, cmd.outputTail);
        }
      }
      if (text) send({ type: 'output', data: text });
    });
    const finish = () => {
      if (closed) return;
      closed = true;
      session.terminals.delete(close);
      void tty.exitCode().then((exitCode) => send({ type: 'exit', exitCode }));
      void session.log.append({ type: 'terminal_close', terminalId }).catch(() => undefined);
    };
    tty.stream.on('end', finish);
    tty.stream.on('close', finish);
    tty.stream.on('error', finish);
    const close = () => {
      tty.stream.end();
      tty.stream.destroy();
      finish();
    };
    session.terminals.add(close);
    await session.log.append({ type: 'terminal_open', terminalId });

    // Resize is an API call while input goes through the attached stream: keep them in order so
    // a command typed right after a resize sees the new size.
    let pendingResize: Promise<void> = Promise.resolve();
    return {
      input: (data) => {
        if (closed) return;
        session.lastActivity = Date.now();
        if (!markerSeen) for (const line of keystrokes.feed(data)) logCommand(line);
        void pendingResize.then(() => {
          if (!closed) tty.stream.write(data);
        });
      },
      resize: (cols, rows) => {
        pendingResize = pendingResize.then(() => tty.resize(cols, rows)).catch(() => undefined);
      },
      close,
    };
  }

  // ---------------------------------------------------------------- persistence

  private toInfo(meta: SessionMeta, problem: LoadedProblem | undefined): SessionInfo {
    return {
      id: meta.id,
      problemId: meta.problemId,
      status: meta.status === 'ended' ? 'ended' : 'running',
      createdAt: meta.createdAt,
      ...(meta.endedAt ? { endedAt: meta.endedAt } : {}),
      ...(meta.endReason ? { endReason: meta.endReason } : {}),
      ...(meta.overtimeUntil ? { overtimeUntil: meta.overtimeUntil } : {}),
      ...(meta.debrief ? { debrief: meta.debrief } : {}),
      ...(problem ? { problem: toPublicProblem(problem.manifest, problem.source) } : {}),
    };
  }

  private async saveMeta(dir: string, meta: SessionMeta): Promise<void> {
    await writeFile(path.join(dir, 'session.json'), `${JSON.stringify(meta, null, 2)}\n`, {
      mode: 0o600,
    });
  }

  private async readMeta(dir: string): Promise<SessionMeta | null> {
    try {
      const parsed = SessionMeta.safeParse(
        JSON.parse(await readFile(path.join(dir, 'session.json'), 'utf8')),
      );
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  private async readAllMeta(): Promise<SessionMeta[]> {
    let names: string[];
    try {
      names = await readdir(this.sessionsDir);
    } catch {
      return [];
    }
    const metas = await Promise.all(
      names
        .filter((n) => SessionId.safeParse(n).success)
        .map((n) => this.readMeta(path.join(this.sessionsDir, n))),
    );
    return metas.filter((m): m is SessionMeta => m !== null);
  }
}

/** Copies a problem workspace, skipping symlinks and ignored dirs (node_modules, caches…). */
export async function copyWorkspace(src: string, dest: string): Promise<void> {
  await cp(src, dest, {
    recursive: true,
    errorOnExist: true,
    force: false,
    verbatimSymlinks: true,
    filter: async (from) => {
      const st = await lstat(from);
      if (st.isSymbolicLink()) return false;
      // The session's git repo is created at start (baseline): never import one.
      if (from !== src && path.basename(from) === '.git') return false;
      if (st.isDirectory() && from !== src && IGNORED_DIRS.has(path.basename(from))) return false;
      return st.isDirectory() || st.isFile();
    },
  });
}
