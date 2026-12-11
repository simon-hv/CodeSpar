import { z } from 'zod';
import { ProblemId } from './problem.js';
import { SessionEndReason, SessionId } from './session.js';
import type { DebriefSummary } from './axes.js';
import { DebriefAxisId } from './axes.js';

/**
 * SPEC §7 debrief (end of session). The coach produces this structured report (zod-validated
 * JSON) when a session ends: bugs found/fixed, feature status, test results, timeline
 * highlights, 1–5 scores with justification on the six rubric axes (weights from the problem
 * manifest) and three concrete improvements.
 *
 * Two projections share one report:
 * - `DebriefReport` is the server-side truth stored in `data/sessions/<id>/report.json`: it
 *   includes hidden bug ids/locations, the hidden acceptance criteria and the reference
 *   solution/notes (revealed only by an explicit "Show solution" request).
 * - `PublicDebriefReport` is what the candidate's browser gets by default: structured facts only
 *   (axis scores/weights, fix statuses, feature status, visible test results, the graded exit
 *   code without its output, a deterministic timeline). No hidden ids/locations/acceptance/
 *   solution/notes and no hidden-test output. Coach prose is withheld because free text can
 *   paraphrase hidden data — with one exception: each axis score carries a `publicJustification`
 *   the coach writes specifically to be spoiler-free (process only), which the server screens
 *   against the hidden data and withholds entirely on any match. Everything else appears only in
 *   the full report behind "Show solution".
 */

/** Default weights (sum 1); the manifest `rubric` overrides them per axis. */
export const DEFAULT_DEBRIEF_WEIGHTS: Record<DebriefAxisId, number> = {
  understanding: 0.2,
  debugging: 0.25,
  agent_usage: 0.2,
  verification: 0.15,
  code_quality: 0.1,
  time_management: 0.1,
};

/**
 * Manifest `rubric` override: a record keyed by axis id (unknown keys are ignored). Returns
 * normalized weights that sum to 1.
 */
export function resolveDebriefWeights(
  rubric: Record<string, number> | undefined,
): Record<DebriefAxisId, number> {
  const weights = { ...DEFAULT_DEBRIEF_WEIGHTS };
  if (rubric) {
    for (const axis of Object.keys(DebriefAxisId.options) as DebriefAxisId[]) {
      const value = rubric[axis];
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) weights[axis] = value;
    }
  }
  const total = Object.values(weights).reduce((sum, weight) => sum + weight, 0);
  if (!(total > 0)) return { ...DEFAULT_DEBRIEF_WEIGHTS };
  for (const axis of Object.keys(weights) as DebriefAxisId[]) weights[axis] /= total;
  return weights;
}

export const BugFixStatus = z.enum(['fixed', 'partial', 'not_fixed']);
export type BugFixStatus = z.infer<typeof BugFixStatus>;

export const FeatureStatus = z.enum([
  'implemented',
  'partially_implemented',
  'not_implemented',
  'not_applicable',
]);
export type FeatureStatus = z.infer<typeof FeatureStatus>;

const TestRun = z.object({
  command: z.string(),
  exitCode: z.number().int().nullable(),
  durationMs: z.number().int().nonnegative(),
  passed: z.boolean(),
  /** Tail of the output (server-side only for the graded run: it may contain hidden tests). */
  outputTail: z.string(),
  truncated: z.boolean(),
  timedOut: z.boolean().optional(),
});
export type TestRun = z.infer<typeof TestRun>;

export const DebriefTests = z.object({
  ran: z.boolean(),
  visible: TestRun.nullable(),
  /** Combined run with `hidden/tests` copied in (grading.command, defaults to commands.test). */
  graded: TestRun.nullable(),
  hiddenTestsCopied: z.boolean(),
  error: z.string().optional(),
});
export type DebriefTests = z.infer<typeof DebriefTests>;

const BugFinding = z.object({
  id: z.string().min(1),
  location: z.string().min(1),
  status: BugFixStatus,
  evidence: z.string().min(1),
});
export type BugFinding = z.infer<typeof BugFinding>;

const FeatureReport = z.object({
  status: FeatureStatus,
  summary: z.string().min(1),
  /** Hidden acceptance criteria (server-side; the public projection omits them). */
  acceptance: z.array(z.string().min(1)).optional(),
});
export type FeatureReport = z.infer<typeof FeatureReport>;

export const DebriefAxisScore = z.object({
  axis: DebriefAxisId,
  weight: z.number().positive(),
  score: z.number().int().min(1).max(5),
  /** Detailed justification: may name hidden bugs/locations, so it is shown only on reveal. */
  justification: z.string().min(1),
  /**
   * Spoiler-free justification (how the candidate worked, never what/where the bugs are).
   * Absent in reports written before it existed; the public projection screens it.
   */
  publicJustification: z.string().min(1).optional(),
});
export type DebriefAxisScore = z.infer<typeof DebriefAxisScore>;

/** The JSON the coach is asked to produce (validated before it is trusted). */
export const DebriefModelOutput = z
  .object({
    bugs: z.array(
      z.object({
        id: z.string().min(1),
        status: BugFixStatus,
        evidence: z.string().min(1),
      }),
    ),
    feature: z.object({
      status: FeatureStatus,
      summary: z.string().min(1),
    }),
    timeline: z.array(z.string().min(1)).min(1).max(12),
    scores: z.array(
      z.object({
        axis: DebriefAxisId,
        score: z.number().int().min(1).max(5),
        justification: z.string().min(1),
        // Optional so a reply that forgets it still yields a debrief (the UI explains the gap).
        publicJustification: z.string().min(1).optional(),
      }),
    ),
    improvements: z.array(z.string().min(1)).min(3).max(3),
  })
  .refine(
    (output) => new Set(output.scores.map((score) => score.axis)).size === 6,
    'scores must cover the six rubric axes exactly once',
  );
export type DebriefModelOutput = z.infer<typeof DebriefModelOutput>;

export const DebriefReport = z
  .object({
    schemaVersion: z.literal(1),
    status: z.enum(['complete', 'unavailable']),
    sessionId: SessionId,
    problemId: ProblemId,
    problemTitle: z.string(),
    endReason: SessionEndReason,
    startedAt: z.string(),
    endedAt: z.string(),
    durationMs: z.number().int().nonnegative(),
    tests: DebriefTests,
    bugs: z.array(BugFinding),
    feature: FeatureReport,
    timeline: z.array(z.string()),
    scores: z.array(DebriefAxisScore).optional(),
    overallScore: z.number().min(1).max(5).optional(),
    improvements: z.array(z.string().min(1)).max(3).optional(),
    generatedAt: z.string(),
    coach: z
      .object({
        provider: z.string(),
        model: z.string().optional(),
        attempts: z.number().int().nonnegative(),
        degraded: z.boolean(),
      })
      .optional(),
    error: z.string().optional(),
    /** Present only when the coach produced the report: reference solution + interviewer notes. */
    reveal: z.object({ solution: z.string(), notes: z.string() }).optional(),
  })
  .refine(
    (report) =>
      report.status === 'unavailable' ||
      (report.scores !== undefined &&
        report.overallScore !== undefined &&
        report.improvements !== undefined),
    'a complete report needs scores, an overall score and three improvements',
  );
export type DebriefReport = z.infer<typeof DebriefReport>;

// ---------------------------------------------------------------- public projection

export const PublicBugFinding = z.object({
  status: BugFixStatus,
  /**
   * The coach's evidence is withheld from the public projection: free text can paraphrase a
   * hidden location or symptom, which substring redaction cannot guarantee. The full report
   * (behind "Show solution") carries the evidence.
   */
  evidence: z.string().min(1).optional(),
});
export type PublicBugFinding = z.infer<typeof PublicBugFinding>;

export const PublicTestRun = z.object({
  command: z.string(),
  exitCode: z.number().int().nullable(),
  durationMs: z.number().int().nonnegative(),
  passed: z.boolean(),
  /** The visible run uses public tests only, so its output is safe to show. */
  outputTail: z.string(),
  truncated: z.boolean(),
  timedOut: z.boolean().optional(),
});
export const PublicTests = z.object({
  ran: z.boolean(),
  visible: PublicTestRun.nullable(),
  graded: z
    .object({
      ran: z.boolean(),
      exitCode: z.number().int().nullable(),
      durationMs: z.number().int().nonnegative(),
      passed: z.boolean(),
      /** Hidden tests ran as part of the graded command; the output itself needs "Show solution". */
      outputAvailable: z.boolean(),
    })
    .nullable(),
  hiddenTestsCopied: z.boolean(),
  error: z.string().optional(),
});
export type PublicTests = z.infer<typeof PublicTests>;

export const PublicAxisScore = z.object({
  axis: DebriefAxisId,
  weight: z.number().positive(),
  score: z.number().int().min(1).max(5),
  /**
   * The coach's spoiler-free justification (`DebriefAxisScore.publicJustification`), present only
   * when it passed the server's hidden-data screen. The detailed justification is never here: it
   * can name hidden bugs, so only the full report (behind "Show solution") carries it. Absent for
   * reports written before spoiler-free justifications existed or when the screen rejected it.
   */
  justification: z.string().min(1).optional(),
});
export type PublicAxisScore = z.infer<typeof PublicAxisScore>;

export const PublicDebriefReport = z.strictObject({
  schemaVersion: z.literal(1),
  status: z.enum(['complete', 'unavailable']),
  sessionId: SessionId,
  problemId: ProblemId,
  problemTitle: z.string(),
  endReason: SessionEndReason,
  endedAt: z.string(),
  durationMs: z.number().int().nonnegative(),
  tests: PublicTests,
  /** In manifest order, without hidden ids/locations or free-text evidence: which bugs were fixed. */
  bugs: z.array(PublicBugFinding),
  feature: z.object({
    status: FeatureStatus,
    /**
     * The coach's summary is withheld from the public projection for the same reason as the
     * justifications; the full report (behind "Show solution") carries it and the acceptance
     * criteria.
     */
    summary: z.string().optional(),
  }),
  timeline: z.array(z.string()),
  scores: z.array(PublicAxisScore).optional(),
  overallScore: z.number().min(1).max(5).optional(),
  improvements: z.array(z.string().min(1)).max(3).optional(),
  generatedAt: z.string(),
  error: z.string().optional(),
});
export type PublicDebriefReport = z.infer<typeof PublicDebriefReport>;

/** Summary embedded in SessionInfo / the sessions list (public scores only). */
export function debriefSummary(report: DebriefReport): DebriefSummary {
  if (report.status === 'unavailable') {
    return {
      available: false,
      generatedAt: report.generatedAt,
      ...(report.error ? { error: report.error } : {}),
    };
  }
  const axes = Object.fromEntries(
    (report.scores ?? []).map((score) => [score.axis, score.score]),
  ) as Record<DebriefAxisId, number>;
  return {
    available: true,
    overallScore: report.overallScore,
    axes,
    generatedAt: report.generatedAt,
  };
}

/** `GET /api/sessions/:id/report` (default) and `?reveal=1` (full, incl. solution/notes). */
export const ReportQuery = z.strictObject({
  reveal: z.enum(['0', '1']).optional(),
});
export type PublicTestRun = z.infer<typeof PublicTestRun>;
