import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import {
  clampAgentMode,
  type AgentPanelMode,
  type AgentServerMessage,
  type OpenFileContext,
  type Settings,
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
}

interface TurnState {
  controller: AbortController;
  hub: ApprovalHub;
  emitter: (msg: AgentServerMessage) => void;
}

/**
 * SPEC §6 runtime: turns, approvals, logging and the per-session WebSocket fan-out. The service
 * never sees the raw API key beyond the provider construction; the browser only ever gets
 * masked settings and agent messages.
 */
export class AgentService {
  private readonly turns = new Map<string, TurnState>();
  private readonly emitters = new Map<string, Set<(msg: AgentServerMessage) => void>>();
  /** Ask/Agent selection per session (in memory; absent = the problem's maximum). */
  private readonly modes = new Map<string, AgentPanelMode>();

  constructor(private readonly opts: AgentServiceOptions) {}

  private get manager(): SessionManager {
    return this.opts.manager;
  }

  private emit(sessionId: string, msg: AgentServerMessage): void {
    for (const emit of this.emitters.get(sessionId) ?? []) emit(msg);
  }

  attach(sessionId: string, emit: (msg: AgentServerMessage) => void): () => void {
    let set = this.emitters.get(sessionId);
    if (!set) {
      set = new Set();
      this.emitters.set(sessionId, set);
    }
    set.add(emit);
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

  async ready(sessionId: string): Promise<AgentServerMessage> {
    const runtime = this.manager.agentRuntime(sessionId);
    const settings = await loadSettings(this.opts.dataDir);
    const status = settingsStatus(settings, await getCliStatus());
    return {
      type: 'ready',
      provider: status.provider,
      model: status.model,
      mode: this.currentMode(sessionId, runtime.mode),
      maxMode: runtime.mode,
      providerReady: status.ready,
      ...(status.reason ? { reason: status.reason } : {}),
    };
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
    const emitter = (msg: AgentServerMessage) => {
      if (msg.type === 'text') fullText += msg.delta;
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
    };

    const controller = new AbortController();
    this.turns.set(sessionId, { controller, hub, emitter });
    await this.manager.logEvent(sessionId, {
      type: 'agent_prompt',
      text,
      openFile: openFile?.path,
      mode,
    });

    try {
      const result = await provider.streamTurn({
        prompt: buildUserPrompt({ text, openFile }),
        system: buildSystemPrompt({ brief, mode }),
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

  /** The WebSocket went away: stop the turn (no one left to approve its proposals). */
  detach(sessionId: string): void {
    if ((this.emitters.get(sessionId)?.size ?? 0) === 0) this.stopTurn(sessionId);
  }
}
