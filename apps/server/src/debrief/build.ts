import type { DebriefReport, DebriefTests, ProblemManifest } from '@mock-coding/shared';
import { PublicDebriefReport } from '@mock-coding/shared';
import type { PublicTestRun } from '@mock-coding/shared';
import type { ProcessSnapshot } from '../coach/context.js';

/**
 * The public projection of a report. Everything hidden (bug ids/locations/symptoms/hints, the
 * hidden acceptance criteria, the reference solution, interviewer notes and hidden-test output)
 * is dropped, and any leftover occurrence of a hidden literal in public text is redacted — so a
 * careless coach reply cannot leak through the report page.
 */

function clock(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toISOString().slice(11, 19);
}

/** Collects every hidden string that must never appear in a public report field. */
export function hiddenLiterals(
  problem: ProblemManifest,
  solution: string,
  notes: string,
  hiddenTestFiles: string[] = [],
): string[] {
  const literals = new Set<string>();
  const add = (value: string | undefined, min = 4) => {
    if (!value) return;
    for (const line of value.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.length >= min) literals.add(trimmed);
    }
  };
  for (const bug of problem.bugs) {
    literals.add(bug.id);
    add(bug.location);
    add(bug.symptom);
    for (const hint of bug.hints) add(hint, 8);
  }
  for (const line of problem.feature?.acceptance ?? []) add(line, 8);
  add(solution, 12);
  add(notes, 12);
  for (const file of hiddenTestFiles) {
    literals.add(file);
    add(file.split('/').pop(), 6);
  }
  return [...literals].sort((a, b) => b.length - a.length);
}

/** Replaces hidden literals in `text` (longest first, exact substrings). */
export function redactText(text: string, literals: string[]): string {
  let out = text;
  for (const literal of literals) {
    if (literal.length < 4) continue;
    out = out.split(literal).join('[redacted]');
  }
  return out;
}

export function publicTests(tests: DebriefTests): PublicDebriefReport['tests'] {
  const visible: PublicTestRun | null = tests.visible
    ? {
        command: tests.visible.command,
        exitCode: tests.visible.exitCode,
        durationMs: tests.visible.durationMs,
        passed: tests.visible.passed,
        outputTail: tests.visible.outputTail,
        truncated: tests.visible.truncated,
        ...(tests.visible.timedOut ? { timedOut: true } : {}),
      }
    : null;
  const graded = tests.graded
    ? {
        ran: true,
        exitCode: tests.graded.exitCode,
        durationMs: tests.graded.durationMs,
        passed: tests.graded.passed,
        // The graded run includes hidden tests: its output is only available behind "Show solution".
        outputAvailable: true,
      }
    : null;
  return {
    ran: tests.ran,
    visible,
    graded,
    hiddenTestsCopied: tests.hiddenTestsCopied,
    ...(tests.error ? { error: tests.error } : {}),
  };
}

function unavailableReport(
  report: DebriefReport,
  problem: ProblemManifest,
  timeline: string[],
): PublicDebriefReport {
  return PublicDebriefReport.parse({
    schemaVersion: 1,
    status: 'unavailable',
    sessionId: report.sessionId,
    problemId: report.problemId,
    problemTitle: report.problemTitle,
    endReason: report.endReason,
    endedAt: report.endedAt,
    durationMs: report.durationMs,
    tests: publicTests(report.tests),
    bugs: [],
    feature: {
      status: 'not_applicable',
      summary: 'The coach could not produce a debrief for this session.',
    },
    timeline: timeline.map((line) => redactText(line, hiddenLiterals(problem, '', ''))),
    generatedAt: report.generatedAt,
    ...(report.error ? { error: report.error } : {}),
  });
}

/** Public report for the candidate (no hidden ids, locations, acceptance, solution or notes). */
export function publicReport(
  report: DebriefReport,
  problem: ProblemManifest,
  hiddenTestFiles: string[] = [],
): PublicDebriefReport {
  if (report.status === 'unavailable') {
    return unavailableReport(report, problem, report.timeline);
  }
  const literals = hiddenLiterals(
    problem,
    report.reveal?.solution ?? '',
    report.reveal?.notes ?? '',
    hiddenTestFiles,
  );
  const redact = (text: string) => redactText(text, literals);
  const scores = (report.scores ?? []).map((score) => ({
    axis: score.axis,
    weight: score.weight,
    score: score.score,
    justification: redact(score.justification),
  }));
  return PublicDebriefReport.parse({
    schemaVersion: 1,
    status: 'complete',
    sessionId: report.sessionId,
    problemId: report.problemId,
    problemTitle: report.problemTitle,
    endReason: report.endReason,
    endedAt: report.endedAt,
    durationMs: report.durationMs,
    tests: publicTests(report.tests),
    bugs: (report.bugs ?? []).map((bug) => ({
      status: bug.status,
      evidence: redact(bug.evidence),
    })),
    feature: {
      status: report.feature.status,
      summary: redact(report.feature.summary),
    },
    timeline: report.timeline.map((line) => redact(line)),
    scores: scores.length === 6 ? scores : undefined,
    overallScore: report.overallScore,
    improvements: report.improvements?.map((item) => redact(item)),
    generatedAt: report.generatedAt,
  });
}

/** Deterministic highlights used when the coach is unavailable or as a fallback timeline. */
export function deterministicTimeline(
  snapshot: ProcessSnapshot,
  tests: DebriefTests,
  endReason: DebriefReport['endReason'],
): string[] {
  const lines: string[] = [];
  if (snapshot.firstEditAt) lines.push(`First edit at ${clock(snapshot.firstEditAt)}.`);
  if (snapshot.editedBeforeVerifying)
    lines.push('The first edit came before any test or command run.');
  if (snapshot.testRuns > 0)
    lines.push(
      `${snapshot.testRuns} test run(s) during the session, ${snapshot.passingTestRuns} green.`,
    );
  if (tests.visible)
    lines.push(
      `End-of-session visible tests: exit ${tests.visible.exitCode ?? '?'} — ${tests.visible.passed ? 'passed' : 'failed'}.`,
    );
  if (tests.graded)
    lines.push(
      `End-of-session grading with hidden tests: exit ${tests.graded.exitCode ?? '?'} — ${tests.graded.passed ? 'passed' : 'failed'}.`,
    );
  lines.push(`Session ended (${endReason}).`);
  return lines.slice(0, 12);
}
