import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  DebriefReport,
  resolveDebriefWeights,
  type DebriefAxisId,
  type DebriefModelOutput,
  type DebriefReport as DebriefReportType,
  type PublicDebriefReport,
} from '@mock-coding/shared';
import { loadSettings, resolveModel, settingsStatus } from '../settings.js';
import { readBrief } from '../problems/loader.js';
import {
  buildProcessSnapshot,
  diffWorkspaces,
  readInterviewerNotes,
  readSolutionPatch,
  type ProcessSnapshot,
} from '../coach/context.js';
import {
  createCoachProvider,
  type CoachProvider,
  type CoachProviderContext,
} from '../coach/provider.js';
import type { SessionManager } from '../sessions/manager.js';
import { readEvents } from '../sessions/eventLog.js';
import type { LoadedProblem } from '../problems/loader.js';
import { publicReport, deterministicTimeline } from './build.js';
import { runGrading } from './runTests.js';
import { buildDebriefSystemPrompt, buildDebriefUserPrompt, parseDebriefOutput } from './prompts.js';

export class DebriefError extends Error {
  constructor(
    message: string,
    readonly statusCode: 502,
  ) {
    super(message);
  }
}

export interface DebriefServiceOptions {
  manager: SessionManager;
  dataDir: string;
  /** Overrides the coach provider factory (tests inject a fake). */
  createProvider?: (
    settings: Awaited<ReturnType<typeof loadSettings>>,
    ctx: CoachProviderContext,
  ) => CoachProvider;
  /** Per-model-attempt timeout (default 60 s). */
  timeoutMs?: number;
  /** Repairs after an invalid JSON/validation failure (default 2 → up to 3 calls). */
  maxRepairs?: number;
  /** Timeout for one grading phase (default 5 min). */
  gradingTimeoutMs?: number;
  logger?: {
    warn: (obj: object, msg: string) => void;
    info: (obj: object, msg: string) => void;
    error: (obj: object, msg: string) => void;
  };
}

interface CoachInfo {
  provider: string;
  model?: string;
  attempts: number;
  degraded: boolean;
}

interface BaseReport {
  schemaVersion: 1;
  sessionId: string;
  problemId: string;
  problemTitle: string;
  endReason: DebriefReportType['endReason'];
  startedAt: string;
  endedAt: string;
  generatedAt: string;
  durationMs: number;
  tests: DebriefReportType['tests'];
  reveal: { solution: string; notes: string };
}

export class DebriefService {
  private readonly opts: DebriefServiceOptions;

  constructor(opts: DebriefServiceOptions) {
    this.opts = opts;
  }

  private get manager(): SessionManager {
    return this.opts.manager;
  }

  private get dataDir(): string {
    return this.opts.dataDir;
  }

  private get logger(): Required<NonNullable<DebriefServiceOptions['logger']>> {
    return (
      this.opts.logger ?? {
        warn: () => undefined,
        info: () => undefined,
        error: () => undefined,
      }
    );
  }

  /**
   * Grades the workspace (visible, then hidden), asks the coach for the structured debrief and
   * writes `data/sessions/<id>/report.json` (mode 600). Always writes a report — with
   * `status: 'unavailable'` when the coach cannot produce one — so the session page/history can
   * show something honest instead of a silence.
   */
  async run(
    sessionId: string,
    endReason: DebriefReportType['endReason'],
  ): Promise<DebriefReportType> {
    const problem = this.manager.problemOf(sessionId); // live only
    const sessionDir = await this.manager.sessionDir(sessionId);
    const info = await this.manager.info(sessionId);
    const endedAt = new Date().toISOString();
    const durationMs = Math.max(
      0,
      new Date(endedAt).getTime() - new Date(info.createdAt).getTime(),
    );

    const grading = await runGrading(this.manager, sessionId, {
      timeoutMs: this.opts.gradingTimeoutMs ?? 5 * 60_000,
    });
    const [diff, events] = await Promise.all([
      diffWorkspaces(path.join(problem.dir, 'workspace'), path.join(sessionDir, 'workspace')),
      readEvents(sessionDir),
    ]);
    const snapshot = buildProcessSnapshot(events, problem.manifest);
    const weights = resolveDebriefWeights(problem.manifest.rubric);

    const base: BaseReport = {
      schemaVersion: 1,
      sessionId,
      problemId: problem.manifest.id,
      problemTitle: problem.manifest.title,
      endReason,
      startedAt: info.createdAt,
      endedAt,
      generatedAt: endedAt,
      durationMs,
      tests: grading.tests,
      reveal: {
        solution: await readSolutionPatch(problem.dir),
        notes: await readInterviewerNotes(problem.dir),
      },
    };

    let output: DebriefModelOutput | undefined;
    let attempts = 0;
    let coachInfo: CoachInfo | undefined;
    let failure: string | undefined;

    try {
      const settings = await loadSettings(this.dataDir);
      const status = settingsStatus(settings);
      if (!status.ready) {
        throw new Error(`No coach model available: ${status.reason ?? 'check Settings.'}`);
      }
      const ctx: CoachProviderContext = {
        sessionDir,
        coachCwd: path.join(sessionDir, 'coach-cwd'),
      };
      await mkdir(ctx.coachCwd, { recursive: true, mode: 0o700 });
      const provider = this.opts.createProvider
        ? this.opts.createProvider(settings, ctx)
        : createCoachProvider(settings, ctx);

      const system = buildDebriefSystemPrompt();
      const user = buildDebriefUserPrompt({
        brief: await readBrief(problem),
        notes: await readInterviewerNotes(problem.dir),
        manifest: problem.manifest,
        diff,
        snapshot,
        events,
        tests: {
          visibleCommand: problem.manifest.commands.test,
          visibleExit: grading.tests.visible?.exitCode ?? null,
          gradedCommand: problem.manifest.grading.command ?? problem.manifest.commands.test,
          gradedExit: grading.tests.graded?.exitCode ?? null,
          hiddenTestsCopied: grading.tests.hiddenTestsCopied,
        },
      });

      const maxRepairs = this.opts.maxRepairs ?? 2;
      let prompt = user;
      for (let attempt = 0; attempt <= maxRepairs; attempt++) {
        attempts += 1;
        const text = await this.callProvider(provider, system, prompt);
        try {
          output = parseDebriefOutput(text);
          break;
        } catch (err) {
          this.logger.warn({ err, attempt: attempt + 1 }, 'coach debrief rejected by validation');
          prompt =
            `${user}\n\nREPAIR: your previous reply was not a valid debrief JSON ` +
            `(${err instanceof Error ? err.message : String(err)}). Reply with ONE JSON object ` +
            'only, exactly in the requested shape: every bug id once, all six axes, three improvements. ' +
            'No prose, no markdown fences, no code.';
        }
      }
      coachInfo = {
        provider: provider.id,
        model: resolveModel(settings),
        attempts,
        degraded: output === undefined,
      };
      if (!output)
        failure = `The coach did not produce a valid debrief after ${attempts} attempt(s).`;
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
      this.logger.error({ err, sessionId }, 'coach debrief failed');
    }

    const report = output
      ? this.completeReport({ problem, base, output, weights, coachInfo: coachInfo! })
      : this.unavailableReport({
          base,
          snapshot,
          grading: grading.tests,
          endReason,
          failure,
          coachInfo,
        });

    const parsed = DebriefReport.parse(report);
    await this.writeReport(sessionId, parsed);
    this.logger.info(
      { sessionId, status: parsed.status, overall: parsed.overallScore },
      'debrief written',
    );
    return parsed;
  }

  private completeReport({
    problem,
    base,
    output,
    weights,
    coachInfo,
  }: {
    problem: LoadedProblem;
    base: BaseReport;
    output: DebriefModelOutput;
    weights: Record<DebriefAxisId, number>;
    coachInfo: CoachInfo;
  }): DebriefReportType {
    const bugs = problem.manifest.bugs.map((bug) => {
      const found = output.bugs.find((entry) => entry.id === bug.id);
      return found
        ? { id: bug.id, location: bug.location, status: found.status, evidence: found.evidence }
        : {
            id: bug.id,
            location: bug.location,
            status: 'not_fixed' as const,
            evidence: 'No change to this file was detected in the final diff.',
          };
    });
    const feature = problem.manifest.feature
      ? {
          status: output.feature.status,
          summary: output.feature.summary,
          acceptance: problem.manifest.feature.acceptance,
        }
      : {
          status: 'not_applicable' as const,
          summary: 'This problem has no feature task.',
          acceptance: [],
        };

    const scores = (Object.keys(weights) as (keyof typeof weights)[]).map((axis) => {
      const entry = output.scores.find((score) => score.axis === axis);
      return {
        axis,
        weight: weights[axis],
        score: entry?.score ?? 3,
        justification: entry?.justification ?? 'No justification provided.',
        // Stored as written; the public projection screens it against the hidden data.
        ...(entry?.publicJustification ? { publicJustification: entry.publicJustification } : {}),
      };
    });
    const overallScore =
      Math.round(scores.reduce((sum, score) => sum + score.score * score.weight, 0) * 100) / 100;
    const gradingLine = `End-of-session grading: visible exit ${base.tests.visible?.exitCode ?? '?'}, graded exit ${base.tests.graded?.exitCode ?? '?'}.`;

    return DebriefReport.parse({
      ...base,
      status: 'complete',
      bugs,
      feature,
      scores,
      overallScore,
      timeline: [...output.timeline, gradingLine].slice(0, 12),
      improvements: output.improvements,
      coach: coachInfo,
    });
  }

  private unavailableReport({
    base,
    snapshot,
    grading,
    endReason,
    failure,
    coachInfo,
  }: {
    base: BaseReport;
    snapshot: ProcessSnapshot;
    grading: DebriefReportType['tests'];
    endReason: DebriefReportType['endReason'];
    failure?: string;
    coachInfo: CoachInfo | undefined;
  }): DebriefReportType {
    return DebriefReport.parse({
      ...base,
      reveal: undefined,
      status: 'unavailable',
      bugs: [],
      feature: {
        status: 'not_applicable',
        summary: 'The coach could not produce a debrief for this session.',
      },
      timeline: deterministicTimeline(snapshot, grading, endReason),
      error:
        (failure ?? coachInfo?.degraded === true)
          ? 'The coach did not produce a valid debrief.'
          : 'The coach is unavailable.',
      coach: coachInfo
        ? {
            provider: coachInfo.provider,
            attempts: coachInfo.attempts,
            degraded: coachInfo.degraded,
          }
        : undefined,
    });
  }

  private async callProvider(
    provider: CoachProvider,
    system: string,
    prompt: string,
  ): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.opts.timeoutMs ?? 60_000);
    try {
      return await provider.stream({ system, prompt, signal: controller.signal });
    } catch (err) {
      if (controller.signal.aborted) throw new Error('coach timed out', { cause: err });
      throw new Error('coach provider failed', { cause: err });
    } finally {
      clearTimeout(timer);
    }
  }

  private async writeReport(sessionId: string, report: DebriefReportType): Promise<void> {
    const dir = await this.manager.sessionDir(sessionId);
    await writeFile(path.join(dir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, {
      mode: 0o600,
    });
  }

  /** The stored full report (server-side, includes hidden data + reveal). Null when absent. */
  async readReport(sessionId: string): Promise<DebriefReportType | null> {
    const dir = await this.manager.sessionDir(sessionId).catch(() => null);
    if (!dir) return null;
    try {
      return DebriefReport.parse(JSON.parse(await readFile(path.join(dir, 'report.json'), 'utf8')));
    } catch {
      return null;
    }
  }

  /** The public report for the candidate: hidden fields dropped and redacted. */
  async readPublicReport(sessionId: string): Promise<PublicDebriefReport | null> {
    const report = await this.readReport(sessionId);
    if (!report) return null;
    return this.publicReport(sessionId, report);
  }

  async publicReport(
    sessionId: string,
    report: DebriefReportType,
  ): Promise<PublicDebriefReport | null> {
    const problem = await this.manager.problemById(sessionId).catch(() => null);
    if (!problem) return null;
    return publicReport(report, problem.manifest, await hiddenTestFiles(problem.dir));
  }
}

/** Relative paths of `hidden/tests/**` files (screened out of public text); [] when absent. */
async function hiddenTestFiles(problemDir: string): Promise<string[]> {
  const root = path.join(problemDir, 'hidden', 'tests');
  try {
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)))
      .sort();
  } catch {
    return [];
  }
}
