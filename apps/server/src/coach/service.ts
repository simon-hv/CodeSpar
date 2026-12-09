import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type {
  AgentSettings,
  CoachHistoryEntry,
  CoachReply,
  CoachSource,
} from '@mock-coding/shared';
import { loadSettings } from '../agent/settings.js';
import { readBrief } from '../problems/loader.js';
import { readEvents } from '../sessions/eventLog.js';
import type { SessionManager } from '../sessions/manager.js';
import {
  buildProcessSnapshot,
  diffWorkspaces,
  readInterviewerNotes,
  readSolutionPatch,
} from './context.js';
import { guardReply, type GuardOptions } from './guard.js';
import { forbiddenCoachText } from './hidden.js';
import { buildCoachSystemPrompt, buildCoachUserPrompt } from './prompts.js';
import { createCoachProvider, type CoachProvider, type CoachProviderContext } from './provider.js';
import { detectTopic } from './topic.js';
import { coachHistory } from './history.js';
import { SilentObserver, type ObserverOptions } from './observer.js';

/** Shown only when every model attempt was rejected as a spoiler: process-only, no code. */
const FALLBACK_HINT =
  "Let's slow down: reproduce the failure first — run the failing test, read the exact error, and tell me what you observe. Then show me the current diff and I'll give you the next step.";

export class CoachError extends Error {
  constructor(
    message: string,
    readonly statusCode: 404 | 409 | 502 | 504,
  ) {
    super(message);
  }
}

export interface CoachServiceOptions {
  manager: SessionManager;
  dataDir: string;
  /** Overrides the provider factory (tests inject a fake). */
  createProvider?: (settings: AgentSettings, ctx: CoachProviderContext) => CoachProvider;
  observer?: ObserverOptions;
  /** Per-request timeout (default 30 s). */
  timeoutMs?: number;
  /** Regeneration attempts after a spoiler rejection (default 2 → up to 3 model calls). */
  maxRepairs?: number;
  logger?: {
    warn: (obj: object, msg: string) => void;
    info: (obj: object, msg: string) => void;
    error: (obj: object, msg: string) => void;
  };
}

/**
 * SPEC §7 live coach: same provider settings as the agent, its own system prompt, a hidden-data
 * context (brief, bug hint ladders, interviewer notes, event log, diff vs pristine), ladder
 * escalation per topic, an anti-spoiler guard with regeneration, and the silent observer.
 */
export class CoachService {
  readonly observer: SilentObserver;
  private readonly opts: CoachServiceOptions;

  constructor(opts: CoachServiceOptions) {
    this.opts = opts;
    this.observer = new SilentObserver({
      manager: opts.manager,
      dataDir: opts.dataDir,
      options: opts.observer,
      logger: opts.logger,
    });
  }

  private get manager(): SessionManager {
    return this.opts.manager;
  }

  private get dataDir(): string {
    return this.opts.dataDir;
  }

  private get logger(): Required<NonNullable<CoachServiceOptions['logger']>> {
    return (
      this.opts.logger ?? {
        warn: () => undefined,
        info: () => undefined,
        error: () => undefined,
      }
    );
  }

  /** `GET /api/sessions/:id/coach/history` — hints shown in the Coach tab. */
  async history(sessionId: string): Promise<CoachHistoryEntry[]> {
    const dir = await this.manager.sessionDir(sessionId);
    return coachHistory(await readEvents(dir));
  }

  /**
   * `POST /api/sessions/:id/coach` — one short hint. Escalates the topic's hint ladder on
   * repeated asks, guards the reply against spoilers, and logs request/answer to the event log.
   */
  async requestHint(sessionId: string, question?: string): Promise<CoachReply> {
    const problem = this.manager.problemOf(sessionId); // 404 when ended/unknown
    const sessionDir = await this.manager.sessionDir(sessionId);
    const settings = await loadSettings(this.dataDir);
    if (settings.provider === 'api-key' && !settings.apiKey) {
      throw new CoachError(
        'No coach model configured: add an Anthropic API key in Settings or switch to the Claude subscription.',
        409,
      );
    }

    const trimmed = question?.trim() || undefined;
    const events = await readEvents(sessionDir);
    const detection = detectTopic(problem.manifest, trimmed, (relative) =>
      existsSync(path.join(sessionDir, 'workspace', relative)),
    );
    const bug = detection.bugId
      ? problem.manifest.bugs.find((candidate) => candidate.id === detection.bugId)
      : undefined;
    const previousHints = bug
      ? events.filter((event) => event.type === 'coach_hint_given' && event.topic === bug.id).length
      : 0;
    const level = bug ? Math.min(previousHints, bug.hints.length - 1) : 0;

    const requestId = randomBytes(8).toString('hex');
    await this.manager.logEvent(sessionId, {
      type: 'coach_hint_requested',
      requestId,
      question: trimmed,
    });

    const [brief, notes, solution, diff] = await Promise.all([
      readBrief(problem),
      readInterviewerNotes(problem.dir),
      readSolutionPatch(problem.dir),
      diffWorkspaces(path.join(problem.dir, 'workspace'), path.join(sessionDir, 'workspace')),
    ]);

    const ctx: CoachProviderContext = {
      sessionDir,
      coachCwd: path.join(sessionDir, 'coach-cwd'),
    };
    await mkdir(ctx.coachCwd, { recursive: true, mode: 0o700 });
    const provider = this.opts.createProvider
      ? this.opts.createProvider(settings, ctx)
      : createCoachProvider(settings, ctx);

    const system = buildCoachSystemPrompt();
    // The candidate is authorized for one rung only; the guard regenerates any reply that
    // echoes a bug id, a later rung or interviewer notes (server-side, never sent back).
    const forbidden: GuardOptions = forbiddenCoachText(problem.manifest, bug, level, notes);
    const topicLabel = bug ? 'a bug in this problem' : detection.topic;
    const user = buildCoachUserPrompt({
      brief,
      notes,
      manifest: problem.manifest,
      bug,
      level,
      topic: topicLabel,
      question: trimmed,
      previousHints,
      snapshot: buildProcessSnapshot(events, problem.manifest),
      recentEvents: events,
      diff,
    });

    const answer = await this.generate(provider, system, user, solution, forbidden);
    const source: CoachSource = answer.source;
    const ts = new Date().toISOString();
    await this.manager.logEvent(sessionId, {
      type: 'coach_hint_given',
      requestId,
      hint: answer.text,
      topic: detection.topic,
      level,
      ...(bug ? { bugId: bug.id } : {}),
      source,
      blocked: answer.blocked,
    });
    this.logger.info(
      { sessionId, requestId, topic: detection.topic, level, source, blocked: answer.blocked },
      'coach hint given',
    );

    return {
      ts,
      hint: answer.text,
      level,
      blocked: answer.blocked,
      source,
    };
  }

  /** Guarded generation: regenerate up to maxRepairs times, then fall back to a process hint. */
  private async generate(
    provider: CoachProvider,
    system: string,
    user: string,
    solution: string,
    forbidden: GuardOptions,
  ): Promise<{ text: string; source: CoachSource; blocked: boolean }> {
    const maxRepairs = this.opts.maxRepairs ?? 2;
    let prompt = user;
    for (let attempt = 0; attempt <= maxRepairs; attempt++) {
      const text = (await this.callProvider(provider, system, prompt)).trim();
      const verdict = guardReply(text, solution, forbidden);
      if (verdict.ok) return { text, source: 'model', blocked: false };
      this.logger.warn(
        { reason: verdict.reason, attempt: attempt + 1 },
        'coach reply rejected by the anti-spoiler guard',
      );
      prompt =
        `${user}\n\nREPAIR: your previous reply was rejected because it contained code, a patch, ` +
        'a solution line, a hidden bug id, or an unauthorized hint rung / interviewer note. ' +
        'Rewrite the same hint as plain prose only — no code blocks, no diff/patch markers, ' +
        'no hidden identifiers, nothing from later rungs or the notes. Keep the same level ' +
        'and add nothing else.';
    }
    return { text: FALLBACK_HINT, source: 'fallback', blocked: true };
  }

  private async callProvider(
    provider: CoachProvider,
    system: string,
    prompt: string,
  ): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.opts.timeoutMs ?? 30_000);
    try {
      return await provider.stream({ system, prompt, signal: controller.signal });
    } catch (err) {
      if (controller.signal.aborted) {
        throw new CoachError('Coach timed out. Try again.', 504);
      }
      this.logger.error({ err }, 'coach provider failed');
      throw new CoachError(
        'Coach unavailable. Check the provider settings in Settings and try again.',
        502,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  stop(): Promise<void> {
    return this.observer.stop();
  }
}
