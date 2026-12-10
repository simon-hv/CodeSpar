import type { DebriefReport, DebriefTests, ProblemManifest } from '@mock-coding/shared';
import { PublicDebriefReport } from '@mock-coding/shared';
import type { PublicTestRun } from '@mock-coding/shared';
import type { ProcessSnapshot } from '../coach/context.js';

/**
 * The public projection of a report. Everything hidden (bug ids/locations/symptoms/hints, the
 * hidden acceptance criteria, the reference solution, interviewer notes and hidden-test output)
 * is dropped; bug evidence is withheld entirely because free text can paraphrase a hidden
 * location/symptom. The only coach prose that may go public is each score's spoiler-free
 * `publicJustification`, and only after `screenPublicText` finds no hidden literal (or its
 * path/function components) and nothing code-like in it — otherwise it is withheld whole.
 */

function clock(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toISOString().slice(11, 19);
}

/**
 * Inflection variants of an identifier, so a paraphrase such as "doubling" or "doubled"
 * still matches the hidden function name "double".
 */
function identifierVariants(name: string): string[] {
  const variants = new Set([name]);
  const add = (value: string) => {
    if (value.length >= 4 && value !== name) variants.add(value);
  };
  add(`${name}s`);
  if (!name.endsWith('e') && !name.endsWith('y')) add(`${name}es`);
  add(`${name}er`);
  add(`${name}ers`);
  if (name.endsWith('y') && name.length > 4 && /[^aeiou]y$/.test(name)) {
    const base = `${name.slice(0, -1)}i`;
    add(`${base}d`);
    add(`${base}ng`);
    add(`${base}es`);
  } else if (name.endsWith('e')) {
    add(`${name}d`);
    add(`${name.slice(0, -1)}ing`);
  } else {
    add(`${name}ed`);
    add(`${name}ing`);
  }
  return [...variants];
}

/**
 * The parts of a manifest location that can appear separately in coach prose:
 * "src/calc.py (add)" also hides "calc.py" and, in a location-like context, "add";
 * which a coach may paraphrase without quoting the full string. Function names get
 * their inflection variants so "the doubling function" still matches "double".
 */
function locationComponents(location: string): string[] {
  const out = new Set<string>();
  const full = location.trim();
  if (!full) return [];
  out.add(full);

  const paren = full.match(/\(([^()]*)\)\s*$/);
  const head = paren ? full.slice(0, paren.index!).trim() : full;
  const funcs = paren ? (paren[1] ?? '').split(/[,/&]|\band\b/i) : [];

  // Support "path:function" as well as "path (function)".
  const colon = head.lastIndexOf(':');
  const path = colon > 0 ? head.slice(0, colon) : head;
  if (colon > 0) {
    const after = head.slice(colon + 1).trim();
    if (/^[A-Za-z_$][\w$]*$/.test(after) && after.length >= 4) {
      for (const variant of identifierVariants(after)) out.add(variant);
    }
  }

  const segments = path.split(/[/\\]/).filter(Boolean);
  const fileName = segments.at(-1) ?? '';
  if (fileName.includes('.') && fileName.length >= 4) out.add(fileName);

  for (const raw of funcs) {
    const name = raw.trim();
    if (/^[A-Za-z_$][\w$]*$/.test(name) && name.length >= 4) {
      for (const variant of identifierVariants(name)) out.add(variant);
    } else if (/^[A-Za-z_$][\w$]*$/.test(name) && name.length >= 2) {
      // Short names ("add") only match as whole words in a code-like context.
      out.add(name);
    }
  }
  return [...out];
}

/** Collects every hidden string that must never appear in a public report field. */
export function hiddenLiterals(
  problem: ProblemManifest,
  solution: string,
  notes: string,
  hiddenTestFiles: string[] = [],
): string[] {
  const literals = new Set<string>();
  const add = (value: string | undefined, min = 4, diff = false) => {
    if (!value) return;
    for (const line of value.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.length >= min) literals.add(trimmed);
      // A patch line quoted in prose loses its +/- marker: "+  return n * 2;" → "return n * 2;".
      const body = diff ? trimmed.replace(/^[+-]\s*/, '') : trimmed;
      if (body !== trimmed && body.length >= min) literals.add(body);
    }
  };
  for (const bug of problem.bugs) {
    literals.add(bug.id);
    for (const component of locationComponents(bug.location)) literals.add(component);
    add(bug.symptom);
    for (const hint of bug.hints) add(hint, 8);
  }
  for (const line of problem.feature?.acceptance ?? []) add(line, 8);
  add(solution, 12, true);
  add(notes, 12);
  for (const file of hiddenTestFiles) {
    literals.add(file);
    const base = file.split('/').pop() ?? file;
    literals.add(base);
    const dot = base.lastIndexOf('.');
    if (dot > 0) {
      const stem = base.slice(0, dot);
      if (stem.length >= 4) literals.add(stem);
    }
  }
  return [...literals].sort((a, b) => b.length - a.length);
}

const SHORT_IDENTIFIER_CONTEXT =
  /\b(?:function|method|procedure|logic|code|path|file|module|handler|implementation|behavior|behaviour|routine|helper|utility|bug)\b/i;

/**
 * Short identifiers ("add") would be redacted inside ordinary words ("added") if we used
 * plain substring replacement, so they only count when they appear in a location-like
 * context ("the add function").
 */
function redactShortIdentifiers(text: string, literals: string[]): string {
  let out = text;
  for (const literal of literals) {
    if (literal.length >= 4) continue;
    const escaped = literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`\\b${escaped}\\b`, 'gi');
    out = out.replace(pattern, (match, offset: number, whole: string) => {
      const window = whole.slice(Math.max(0, offset - 60), offset + match.length + 60);
      return SHORT_IDENTIFIER_CONTEXT.test(window) ? '[redacted]' : match;
    });
  }
  return out;
}

/** Replaces hidden literals in `text` (longest first, exact substrings). */
export function redactText(text: string, literals: string[]): string {
  let out = text;
  for (const literal of literals) {
    if (literal.length < 4) continue;
    out = out.split(literal).join('[redacted]');
  }
  return redactShortIdentifiers(out, literals);
}

/**
 * Code-like content a spoiler-free sentence never needs: backticks/fences, file names with a
 * source/config extension and workspace-style paths. Conservative on purpose (it also rejects
 * e.g. "Node.js"): a rejected justification is only withheld, never leaked.
 */
const CODE_LIKE =
  /`|\b[\w-]+\.(?:py|pyi|js|mjs|cjs|jsx|ts|tsx|go|rs|java|kt|rb|php|cs|cpp|cc|c|h|hpp|swift|scala|sql|sh|json|ya?ml|toml|ini|cfg|md|txt|html|css|patch|diff)\b|\b(?:src|lib|app|tests?|hidden|pkg|cmd|internal)\/[\w.-]/i;

const MAX_PUBLIC_JUSTIFICATION = 600;

/**
 * Screens a spoiler-free coach sentence before it may enter the public projection. Returns the
 * trimmed text, or `undefined` when it contains ANY hidden literal (case-insensitive; bug ids,
 * locations and their file/function components + inflections, symptoms, hints, acceptance,
 * solution/notes lines, hidden test file names), a short hidden identifier in a code-like
 * context, or code-like content. The whole sentence is withheld rather than partially redacted:
 * "[redacted]" next to the remaining words would itself hint at the hidden data.
 */
export function screenPublicText(text: string, literals: string[]): string | undefined {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > MAX_PUBLIC_JUSTIFICATION) return undefined;
  if (CODE_LIKE.test(trimmed)) return undefined;
  const lower = trimmed.toLowerCase();
  for (const literal of literals) {
    if (literal.length >= 4 && lower.includes(literal.toLowerCase())) return undefined;
  }
  if (redactShortIdentifiers(trimmed, literals) !== trimmed) return undefined;
  return trimmed;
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

/**
 * The public timeline is rebuilt from facts that are already public (visible/graded exit codes
 * and the end reason). The coach's timeline is free text and can paraphrase hidden data, so it
 * is only shown in the full report behind "Show solution".
 */
export function publicTimeline(report: DebriefReport): string[] {
  const lines: string[] = [];
  const visible = report.tests.visible;
  if (visible)
    lines.push(
      `End-of-session visible tests: exit ${visible.exitCode ?? '?'} — ${visible.passed ? 'passed' : 'failed'}.`,
    );
  const graded = report.tests.graded;
  if (graded)
    lines.push(
      `End-of-session grading with hidden tests: exit ${graded.exitCode ?? '?'} — ${graded.passed ? 'passed' : 'failed'}.`,
    );
  lines.push(`Session ended (${report.endReason}).`);
  return lines.slice(0, 12);
}

/**
 * Public report for the candidate: structured facts plus screened spoiler-free justifications.
 *
 * The coach-authored detailed prose (detailed score justifications, the feature summary, the
 * timeline, the improvements) and the bug evidence is withheld, because it is written with the
 * hidden data in view and free text can paraphrase hidden symptoms/locations. It appears only in
 * the full report behind "Show solution". Each score's `publicJustification` — written by the
 * coach under explicit no-spoiler rules — is exposed as `justification` only if it passes
 * `screenPublicText` against every hidden literal; otherwise it is withheld (as it is for reports
 * written before the field existed). The rest is public by construction: axis scores/weights,
 * fix statuses, feature status, visible test results, the graded run's exit code (without its
 * output) and the deterministic timeline.
 */
export function publicReport(
  report: DebriefReport,
  problem: ProblemManifest,
  /** Workspace-relative names of the problem's hidden test files (screened like other literals). */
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
  const scores = (report.scores ?? []).map((score) => {
    const justification =
      score.publicJustification === undefined
        ? undefined
        : screenPublicText(score.publicJustification, literals);
    return {
      axis: score.axis,
      weight: score.weight,
      score: score.score,
      ...(justification ? { justification } : {}),
    };
  });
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
    bugs: (report.bugs ?? []).map((bug) => ({ status: bug.status })),
    feature: { status: report.feature.status },
    timeline: publicTimeline(report),
    scores,
    overallScore: report.overallScore,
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
