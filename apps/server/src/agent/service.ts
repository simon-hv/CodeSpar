import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type {
  AgentServerMessage,
  AgentTurnMessage,
  OpenFileContext,
  Settings,
} from '@mock-coding/shared';
import type { ContainerBackend } from '../sessions/backend.js';
import { dockerBackend } from '../sessions/backend.js';
import { SessionError, type SessionManager } from '../sessions/manager.js';
import { readBrief } from '../problems/loader.js';
import { buildSystemPrompt, buildUserPrompt } from './context.js';
import { createProvider, type AgentProvider } from './provider.js';
import { ApprovalHub, type ToolHost } from './tools.js';
import {
  getCliStatus,
  loadSettings,
  redactKeys,
  resolveModel,
  settingsStatus,
} from '../settings.js';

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
}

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
      mode: runtime.mode,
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

    const problem = this.manager.problemOf(sessionId);
    const brief = await readBrief(problem);
    const hub = new ApprovalHub();
    let fullText = '';
    const emitter = (msg: AgentServerMessage) => {
      if (msg.type === 'text') fullText += msg.delta;
      this.emit(sessionId, msg);
    };

    const host: ToolHost = {
      sessionId,
      workspaceDir: runtime.workspaceDir,
      containerId: runtime.containerId,
      backend: this.opts.backend ?? dockerBackend,
      mode: runtime.mode,
      emit: emitter,
      logEvent: (body) => this.manager.logEvent(sessionId, body),
      writeFile: (rel, content) => this.manager.writeFile(sessionId, rel, content, 'agent'),
      isSealed: () => this.manager.isSealed(sessionId),
      approvals: hub,
    };

    const controller = new AbortController();
    const stream = this.streamOf(sessionId);
    stream.turnStartSeq = stream.seq;
    this.turns.set(sessionId, { controller, hub, emitter });
    await this.manager.logEvent(sessionId, {
      type: 'agent_prompt',
      text,
      openFile: openFile?.path,
    });

    try {
      const result = await provider.streamTurn({
        prompt: buildUserPrompt({ text, openFile }),
        system: buildSystemPrompt({ brief, mode: runtime.mode }),
        model: resolveModel(settings),
        host,
        signal: controller.signal,
      });
      await this.manager.logEvent(sessionId, { type: 'agent_response', text: fullText });
      this.emit(sessionId, { type: 'turn_end', stopReason: result.stopReason, ok: true });
      return true;
    } catch (err) {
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
