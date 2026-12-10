import { createHash, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import {
  AUTO_ACCEPT_OFF,
  clampAgentMode,
  type AgentAutoAccept,
  type AgentPanelMode,
  type AgentServerMessage,
  type AgentTurnMessage,
  type OpenFileContext,
  type Settings,
} from '@mock-coding/shared';
import type { ContainerBackend } from '../sessions/backend.js';
import { dockerBackend } from '../sessions/backend.js';
import { SessionError, type SessionManager } from '../sessions/manager.js';
import { readBrief } from '../problems/loader.js';
import { buildSystemPrompt, buildUserPrompt } from './context.js';
import {
  createProvider,
  resetProviderContext,
  type AgentProvider,
  type AgentTurnResult,
} from './provider.js';
import { recordUsage, type UsageLogger } from '../llm/usage.js';
import { ApprovalHub, type AppliedEdit, type ToolHost } from './tools.js';
import { readWorkspaceFileIfExists } from '../sessions/paths.js';
import {
  getCliStatus,
  loadSettings,
  redactKeys,
  resolveModel,
  settingsStatus,
} from '../settings.js';

/** Applied agent edits kept per session for Revert (oldest dropped first). */
const MAX_REVERTIBLE_EDITS = 50;

export interface AgentServiceOptions {
  manager: SessionManager;
  dataDir: string;
  backend?: ContainerBackend;
  /** Overrides the provider factory (tests inject a fake). */
  createProvider?: (
    settings: Settings,
    ctx: { sessionDir: string; agentCwd: string },
  ) => AgentProvider;
  /**
   * How long a running turn survives without any connected socket (proxy idle-close, network
   * blip, laptop sleep) before it is stopped. A reconnect within this window resumes it.
   */
  detachGraceMs?: number;
  /** Replay buffer cap per session (serialized bytes of turn messages). */
  replayBufferBytes?: number;
  /** Server log for the per-turn token usage line (also written to usage.jsonl). */
  logger?: UsageLogger;
}

const digest = (file: OpenFileContext): string =>
  createHash('sha256').update(file.path).update('\0').update(file.content).digest('hex');

export const DETACH_GRACE_MS = 120_000;
export const REPLAY_BUFFER_BYTES = 4 * 1024 * 1024;

interface TurnState {
  controller: AbortController;
  hub: ApprovalHub;
  emitter: (msg: AgentServerMessage) => void;
}

type ReadyMessage = Extract<AgentServerMessage, { type: 'ready' }>;
type Emit = (msg: AgentServerMessage) => void;

/** Per-session sequenced message log, replayed to reconnecting sockets. */
interface SessionStream {
  seq: number;
  /** `seq` just before the current/last turn's first message. */
  turnStartSeq: number;
  buffer: { seq: number; msg: AgentTurnMessage; bytes: number }[];
  bytes: number;
  graceTimer?: NodeJS.Timeout;
}

export interface ResumeRequest {
  stream?: string;
  since?: number;
}

/**
 * SPEC §6 runtime: turns, approvals, logging and the per-session WebSocket fan-out. The service
 * never sees the raw API key beyond the provider construction; the browser only ever gets
 * masked settings and agent messages.
 *
 * Connection resilience: every turn message gets a per-session `seq` and is kept in a bounded
 * buffer; a reconnecting socket names the last `seq` it saw and gets the rest replayed. A turn
 * outlives its socket for `detachGraceMs`.
 */
export class AgentService {
  private readonly turns = new Map<string, TurnState>();
  private readonly emitters = new Map<string, Set<Emit>>();
  private readonly streams = new Map<string, SessionStream>();
  /** Changes on every server start: clients then know their `seq` no longer applies. */
  readonly streamId = randomUUID();
  /** Ask/Agent selection per session (in memory; absent = the problem's maximum). */
  private readonly modes = new Map<string, AgentPanelMode>();
  /** Auto-accept toggles per session (in memory; absent = both off). */
  private readonly autoAccepts = new Map<string, AgentAutoAccept>();
  /** Applied agent edits that can still be reverted, per session (newest last, capped). */
  private readonly appliedEdits = new Map<string, Map<string, AppliedEdit>>();
  /**
   * Digest of the open file last sent in full, per session, for providers that resume the
   * conversation: an unchanged file is then referenced by path instead of resent each turn.
   * In memory: after a server restart the file is simply sent again.
   */
  private readonly sentOpenFiles = new Map<string, string>();

  constructor(private readonly opts: AgentServiceOptions) {}

  private get manager(): SessionManager {
    return this.opts.manager;
  }

  private streamOf(sessionId: string): SessionStream {
    let stream = this.streams.get(sessionId);
    if (!stream) {
      // Drop the buffers of sessions that ended meanwhile (bounded memory over a long uptime).
      const live = new Set(this.manager.liveIds());
      for (const [id, old] of this.streams) {
        if (!live.has(id) && !this.turns.has(id)) {
          clearTimeout(old.graceTimer);
          this.streams.delete(id);
        }
      }
      stream = { seq: 0, turnStartSeq: 0, buffer: [], bytes: 0 };
      this.streams.set(sessionId, stream);
    }
    return stream;
  }

  private emit(sessionId: string, msg: AgentServerMessage): void {
    if (msg.type === 'ready' || msg.type === 'pong') return; // per-socket, never broadcast
    const stream = this.streamOf(sessionId);
    stream.seq += 1;
    const sequenced = { ...msg, seq: stream.seq } as AgentTurnMessage;
    const bytes = JSON.stringify(sequenced).length;
    stream.buffer.push({ seq: stream.seq, msg: sequenced, bytes });
    stream.bytes += bytes;
    const cap = this.opts.replayBufferBytes ?? REPLAY_BUFFER_BYTES;
    while (stream.bytes > cap && stream.buffer.length > 1) {
      stream.bytes -= stream.buffer.shift()!.bytes;
    }
    for (const emit of this.emitters.get(sessionId) ?? []) emit(sequenced);
  }

  attach(sessionId: string, emit: Emit): () => void {
    let set = this.emitters.get(sessionId);
    if (!set) {
      set = new Set();
      this.emitters.set(sessionId, set);
    }
    set.add(emit);
    const stream = this.streams.get(sessionId);
    if (stream?.graceTimer) {
      clearTimeout(stream.graceTimer);
      stream.graceTimer = undefined;
    }
    return () => {
      set?.delete(emit);
      if (set && set.size === 0) this.emitters.delete(sessionId);
    };
  }

  /** The Ask/Agent selection, clamped to the problem's `agent.mode` (the maximum). */
  currentMode(sessionId: string, maxMode: AgentPanelMode): AgentPanelMode {
    return clampAgentMode(this.modes.get(sessionId) ?? maxMode, maxMode);
  }

  /**
   * Ask/Agent toggle. Logs `agent_mode_changed` and broadcasts the new mode to every tab. A
   * request above the problem's maximum is refused (the panel disables that option anyway). A
   * running turn keeps the mode it started with.
   */
  async setMode(sessionId: string, requested: AgentPanelMode): Promise<boolean> {
    let maxMode: AgentPanelMode;
    try {
      maxMode = this.manager.agentRuntime(sessionId).mode;
    } catch {
      return false;
    }
    const from = this.currentMode(sessionId, maxMode);
    const to = clampAgentMode(requested, maxMode);
    if (to !== requested) {
      this.emit(sessionId, {
        type: 'error',
        message: 'This problem only allows Ask mode: the agent cannot edit files or run commands.',
        retryable: false,
      });
    }
    if (to !== from) {
      this.modes.set(sessionId, to);
      await this.manager.logEvent(sessionId, { type: 'agent_mode_changed', from, to });
    }
    this.emit(sessionId, { type: 'mode', mode: to, maxMode });
    return to === requested;
  }

  autoAccept(sessionId: string): AgentAutoAccept {
    return this.autoAccepts.get(sessionId) ?? AUTO_ACCEPT_OFF;
  }

  /**
   * Auto-accept toggles (SPEC §6). Logs `agent_auto_accept_changed` (the coach/debrief score
   * "not blindly accepting") and broadcasts the state. They only matter in Agent mode; a
   * chat-only problem keeps them off. Applies to the next proposal, even mid-turn.
   */
  async setAutoAccept(
    sessionId: string,
    patch: { edits?: boolean; commands?: boolean },
  ): Promise<void> {
    let maxMode: AgentPanelMode;
    try {
      maxMode = this.manager.agentRuntime(sessionId).mode;
    } catch {
      return;
    }
    const from = this.autoAccept(sessionId);
    const to: AgentAutoAccept =
      maxMode === 'chat'
        ? AUTO_ACCEPT_OFF
        : { edits: patch.edits ?? from.edits, commands: patch.commands ?? from.commands };
    if (to.edits !== from.edits || to.commands !== from.commands) {
      this.autoAccepts.set(sessionId, to);
      await this.manager.logEvent(sessionId, { type: 'agent_auto_accept_changed', ...to });
    }
    this.emit(sessionId, { type: 'auto_accept', autoAccept: to });
  }

  private rememberEdit(sessionId: string, edit: AppliedEdit): void {
    let edits = this.appliedEdits.get(sessionId);
    if (!edits) {
      edits = new Map();
      this.appliedEdits.set(sessionId, edits);
    }
    edits.set(edit.proposalId, edit);
    while (edits.size > MAX_REVERTIBLE_EDITS) edits.delete(edits.keys().next().value!);
  }

  /**
   * Revert an applied agent edit: restores the previous content, but only while the file still
   * holds exactly what the agent wrote (never clobbers later changes). Logs `diff_reverted`.
   */
  async revertEdit(sessionId: string, proposalId: string): Promise<boolean> {
    const fail = (message: string) => {
      this.emit(sessionId, { type: 'reverted', proposalId, ok: false, message });
      return false;
    };
    let workspaceDir: string;
    try {
      workspaceDir = this.manager.agentRuntime(sessionId).workspaceDir;
    } catch {
      return fail('The session is no longer available.');
    }
    const edit = this.appliedEdits.get(sessionId)?.get(proposalId);
    if (!edit) return fail('This edit cannot be reverted (unknown or already reverted).');
    if (edit.oldContent === null)
      return fail(`The agent created ${edit.path}; delete it yourself if you do not want it.`);
    const current = await readWorkspaceFileIfExists(workspaceDir, edit.path).catch(() => null);
    if (current !== edit.newContent)
      return fail(`${edit.path} changed since this edit; revert it by hand.`);
    try {
      await this.manager.writeFile(sessionId, edit.path, edit.oldContent, 'editor');
    } catch (err) {
      return fail(`Revert failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.appliedEdits.get(sessionId)?.delete(proposalId);
    await this.manager.logEvent(sessionId, { type: 'diff_reverted', proposalId, path: edit.path });
    this.emit(sessionId, { type: 'reverted', proposalId, ok: true });
    return true;
  }

  /**
   * "New conversation" (SPEC §6): clears the provider's cross-turn context (the Agent SDK
   * transcript id on disk, so it also holds after a reload or a server restart), logs
   * `agent_conversation_reset` and broadcasts a sequenced `conversation_reset` so every tab, and
   * any socket resuming past it, clears its chat. Refused while a turn runs (stop it first).
   * Mode and auto-accept are untouched.
   */
  async resetConversation(sessionId: string): Promise<boolean> {
    if (this.turns.has(sessionId)) {
      this.emit(sessionId, {
        type: 'error',
        message: 'The agent is still working; stop it before starting a new conversation.',
        retryable: false,
      });
      return false;
    }
    try {
      this.manager.agentRuntime(sessionId);
    } catch {
      return false;
    }
    await resetProviderContext({ sessionDir: path.join(this.manager.sessionsDir, sessionId) });
    // The new conversation has never seen the open file: send it in full on the next turn.
    this.sentOpenFiles.delete(sessionId);
    await this.manager.logEvent(sessionId, { type: 'agent_conversation_reset' });
    this.emit(sessionId, { type: 'conversation_reset' });
    return true;
  }

  isBusy(sessionId: string): boolean {
    return this.turns.has(sessionId);
  }

  async ready(
    sessionId: string,
  ): Promise<Omit<ReadyMessage, 'busy' | 'stream' | 'resumeFrom' | 'gap'>> {
    const runtime = this.manager.agentRuntime(sessionId);
    const settings = await loadSettings(this.opts.dataDir);
    const status = settingsStatus(settings, await getCliStatus());
    return {
      type: 'ready',
      provider: status.provider,
      model: status.model,
      mode: this.currentMode(sessionId, runtime.mode),
      maxMode: runtime.mode,
      autoAccept: this.autoAccept(sessionId),
      providerReady: status.ready,
      ...(status.reason ? { reason: status.reason } : {}),
    };
  }

  /**
   * A socket (re)connects: sends `ready` (with the in-flight turn status), replays the turn
   * messages after `resume.since` (or, for a fresh client, the running turn so far), then
   * subscribes `send` to live messages. Replay + subscribe happen synchronously, so nothing
   * can slip in between. Returns the detach function.
   */
  async connect(sessionId: string, send: Emit, resume: ResumeRequest = {}): Promise<() => void> {
    const base = await this.ready(sessionId);
    const stream = this.streamOf(sessionId);
    const busy = this.turns.has(sessionId);
    const resumable =
      resume.stream === this.streamId &&
      resume.since !== undefined &&
      resume.since >= 0 &&
      resume.since <= stream.seq;
    const from = resumable ? resume.since! : busy ? stream.turnStartSeq : stream.seq;
    const oldest = stream.buffer[0]?.seq ?? stream.seq + 1;
    const gap = from < stream.seq && oldest > from + 1;
    send({
      ...base,
      busy,
      stream: this.streamId,
      resumeFrom: from,
      ...(gap ? { gap: true } : {}),
    });
    for (const entry of stream.buffer) if (entry.seq > from) send(entry.msg);
    return this.attach(sessionId, send);
  }

  /** Starts a turn. Returns false if the agent is already running or the session is gone. */
  async handlePrompt(
    sessionId: string,
    text: string,
    openFile?: OpenFileContext,
  ): Promise<boolean> {
    if (this.turns.has(sessionId)) {
      this.emit(sessionId, {
        type: 'error',
        message: 'The agent is still working; wait for it to finish.',
        retryable: false,
      });
      return false;
    }
    let runtime: ReturnType<SessionManager['agentRuntime']>;
    try {
      runtime = this.manager.agentRuntime(sessionId);
    } catch (err) {
      if (err instanceof SessionError && err.statusCode === 409) {
        this.emit(sessionId, {
          type: 'error',
          message: 'The session is ending; the agent is no longer available.',
          retryable: false,
        });
      }
      return false;
    }
    const settings = await loadSettings(this.opts.dataDir);
    // Key/model check only: a subscription without CLI login fails with the SDK's own error.
    const status = settingsStatus(settings);
    if (!status.ready) {
      this.emit(sessionId, {
        type: 'error',
        message: status.reason ?? 'The configured model is not ready.',
        retryable: false,
      });
      return false;
    }

    const sessionDir = path.join(this.manager.sessionsDir, sessionId);
    const agentCwd = path.join(sessionDir, 'agent-cwd');
    // The Agent SDK spawns the `claude` native binary with this cwd; it must exist.
    await mkdir(agentCwd, { recursive: true });
    const provider = this.opts.createProvider
      ? this.opts.createProvider(settings, { sessionDir, agentCwd })
      : createProvider(settings, { sessionDir, agentCwd });

    // Fixed for the whole turn: a toggle mid-turn applies from the next prompt.
    const mode = this.currentMode(sessionId, runtime.mode);
    const problem = this.manager.problemOf(sessionId);
    const brief = await readBrief(problem);
    const hub = new ApprovalHub();
    let fullText = '';
    let toolCalls = 0;
    let toolOutputChars = 0;
    const emitter = (msg: AgentServerMessage) => {
      if (msg.type === 'text') fullText += msg.delta;
      if (msg.type === 'tool_result') {
        toolCalls += 1;
        toolOutputChars += msg.output.length;
      }
      this.emit(sessionId, msg);
    };

    const host: ToolHost = {
      sessionId,
      workspaceDir: runtime.workspaceDir,
      containerId: runtime.containerId,
      backend: this.opts.backend ?? dockerBackend,
      mode,
      emit: emitter,
      logEvent: (body) => this.manager.logEvent(sessionId, body),
      writeFile: (rel, content) => this.manager.writeFile(sessionId, rel, content, 'agent'),
      isSealed: () => this.manager.isSealed(sessionId),
      approvals: hub,
      autoAccept: () => this.autoAccept(sessionId),
      onEditApplied: (edit) => this.rememberEdit(sessionId, edit),
    };

    const controller = new AbortController();
    const stream = this.streamOf(sessionId);
    stream.turnStartSeq = stream.seq;
    this.turns.set(sessionId, { controller, hub, emitter });
    await this.manager.logEvent(sessionId, {
      type: 'agent_prompt',
      text,
      openFile: openFile?.path,
      mode,
    });

    const openFileDigest = openFile ? digest(openFile) : undefined;
    const openFileUnchanged = Boolean(
      provider.keepsHistory &&
      openFileDigest &&
      this.sentOpenFiles.get(sessionId) === openFileDigest,
    );
    const prompt = buildUserPrompt({ text, openFile, openFileUnchanged });
    const system = buildSystemPrompt({ brief, mode });
    const model = resolveModel(settings);
    const started = Date.now();
    const recordTurn = (ok: boolean, usage: AgentTurnResult['usage']) =>
      recordUsage(
        sessionDir,
        {
          kind: 'agent',
          provider: provider.id,
          model,
          mode,
          ok,
          durationMs: Date.now() - started,
          promptChars: {
            system: system.length,
            brief: brief.length,
            prompt: prompt.length,
            openFile: openFile && !openFileUnchanged ? openFile.content.length : 0,
          },
          ...(usage ? { usage } : {}),
          extra: { toolCalls, toolOutputChars, openFileUnchanged },
        },
        this.opts.logger,
      );

    try {
      const result = await provider.streamTurn({
        prompt,
        system,
        model,
        host,
        signal: controller.signal,
      });
      if (provider.keepsHistory && openFileDigest)
        this.sentOpenFiles.set(sessionId, openFileDigest);
      await recordTurn(true, result.usage);
      await this.manager.logEvent(sessionId, { type: 'agent_response', text: fullText });
      this.emit(sessionId, { type: 'turn_end', stopReason: result.stopReason, ok: true });
      return true;
    } catch (err) {
      await recordTurn(false, undefined);
      const aborted = controller.signal.aborted;
      await this.manager
        .logEvent(sessionId, { type: 'agent_response', text: fullText })
        .catch(() => undefined);
      if (!aborted) {
        const message = redactKeys(err instanceof Error ? err.message : String(err), settings);
        this.emit(sessionId, {
          type: 'error',
          message: `Agent error: ${message}`,
          retryable: true,
        });
      }
      this.emit(sessionId, {
        type: 'turn_end',
        stopReason: aborted ? 'aborted' : 'error',
        ok: false,
      });
      return false;
    } finally {
      this.turns.delete(sessionId);
      hub.rejectAll();
    }
  }

  /** Accept/Reject from the UI. Returns false when the proposal is unknown or already decided. */
  decideApproval(
    sessionId: string,
    proposalId: string,
    decision: 'approved' | 'rejected',
  ): boolean {
    const turn = this.turns.get(sessionId);
    if (!turn) return false;
    return turn.hub.decide(proposalId, decision) !== null;
  }

  stopTurn(sessionId: string): boolean {
    const turn = this.turns.get(sessionId);
    if (!turn) return false;
    turn.controller.abort();
    turn.hub.rejectAll();
    return true;
  }

  /**
   * A WebSocket went away. If it was the last one, the running turn keeps going for
   * `detachGraceMs` (its messages are buffered for the reconnect); after that nobody is left
   * to approve its proposals, so it is stopped.
   */
  detach(sessionId: string): void {
    if ((this.emitters.get(sessionId)?.size ?? 0) > 0) return;
    if (!this.turns.has(sessionId)) return;
    const stream = this.streamOf(sessionId);
    if (stream.graceTimer) return;
    const graceMs = this.opts.detachGraceMs ?? DETACH_GRACE_MS;
    stream.graceTimer = setTimeout(() => {
      stream.graceTimer = undefined;
      if ((this.emitters.get(sessionId)?.size ?? 0) === 0) this.stopTurn(sessionId);
    }, graceMs);
    stream.graceTimer.unref();
  }

  /** Server shutdown: stop running turns and pending grace timers. */
  close(): void {
    for (const stream of this.streams.values()) clearTimeout(stream.graceTimer);
    for (const sessionId of [...this.turns.keys()]) this.stopTurn(sessionId);
  }
}
