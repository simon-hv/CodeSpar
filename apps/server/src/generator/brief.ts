import path from 'node:path';
import type { ProblemDesign } from './design.js';

/**
 * Candidate brief structure (SPEC §8, docs/RESEARCH-real-interviews.md §6) and the checks the
 * generator runs on every generated brief.md before it is saved:
 * - `briefStructureIssues`: required `##` sections in order, numbered `### Task N` items, each
 *   with a "Done when" line, the test command in "How to run and test".
 * - `briefLeaks`: hidden data (bug ids, hint ladder, mechanisms, hidden test files, giveaway
 *   wording) must never reach the candidate.
 */

export interface BriefSection {
  /** Canonical heading the prompt asks for. */
  heading: string;
  /** Accepted variants (matched against the `##` heading text). */
  match: RegExp;
}

/** Required `##` sections, in this order. Other `##` sections may sit between them. */
export const BRIEF_SECTIONS: readonly BriefSection[] = [
  { heading: 'Context', match: /^context\b/i },
  { heading: "What you're working on", match: /^what you(['’]re| are) working on\b/i },
  { heading: 'Your tasks', match: /^your tasks\b/i },
  { heading: 'Constraints and AI usage', match: /^constraints\b/i },
  { heading: 'How to run and test', match: /^how to run\b/i },
  { heading: 'What "done" looks like', match: /^what ["“”']?done["“”']? looks like\b/i },
];

/** Optional `##` sections the prompt allows. */
export const OPTIONAL_SECTIONS = ['Open questions', 'Stretch (optional, not graded)'] as const;

const TASK_HEADING = /^###\s+Task\s+(\d+)\b/i;
const DONE_WHEN = /\bdone when\b/i;

interface Heading {
  level: number;
  text: string;
  line: number;
}

function headings(lines: string[]): Heading[] {
  const out: Heading[] = [];
  let fenced = false;
  lines.forEach((raw, line) => {
    if (/^\s*(```|~~~)/.test(raw)) fenced = !fenced;
    if (fenced) return;
    const m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(raw);
    if (m) out.push({ level: m[1]!.length, text: m[2]!.replace(/[*_`]/g, '').trim(), line });
  });
  return out;
}

/** Bold lead-ins that start their own paragraph (`**Time: 60 minutes.**`, `**Done when:**`). */
const OWN_PARAGRAPH = /^\*\*(time|done when)\b/i;

/**
 * Markdown fixes applied to every generated brief before the checks: a `**Time: …**` or
 * `**Done when:**` line glued to the previous paragraph (or blockquote, by lazy continuation)
 * renders merged into it, so it gets a blank line before it. Code fences are left alone.
 */
export function normalizeBrief(brief: string): string {
  const out: string[] = [];
  let fenced = false;
  for (const line of brief.replace(/\r\n/g, '\n').split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const prev = out.at(-1);
    if (!fenced && OWN_PARAGRAPH.test(line) && prev !== undefined && prev.trim() !== '')
      out.push('');
    out.push(line);
  }
  return out.join('\n');
}

/** Max non-blank lines of the "What you're working on" tour. */
export const TOUR_MAX_LINES = 12;

/**
 * Workspace files (or folders, e.g. `tests/`) the tour names by path. Bare basenames count when
 * unique in the workspace (`money.ts` for `src/money.ts`).
 */
export function tourFiles(text: string, workspaceFiles: Iterable<string>): string[] {
  const files = [...workspaceFiles];
  const dirs = new Set(files.flatMap((f) => (f.includes('/') ? [f.split('/')[0]! + '/'] : [])));
  const baseCount = new Map<string, number>();
  for (const f of files) {
    const b = path.posix.basename(f);
    baseCount.set(b, (baseCount.get(b) ?? 0) + 1);
  }
  const tokens = new Set(
    [...text.matchAll(/[\w./-]+/g)].map((m) => m[0].replace(/^\.\//, '').replace(/[.,:;]+$/, '')),
  );
  const named = new Set<string>();
  for (const f of files) {
    const b = path.posix.basename(f);
    if (/^readme/i.test(b)) continue;
    if (tokens.has(f) || (baseCount.get(b) === 1 && tokens.has(b))) named.add(f);
  }
  for (const d of dirs) if (tokens.has(d)) named.add(d);
  return [...named];
}

/**
 * Structural problems of a brief (empty = OK). `minTasks` = one task per reported problem
 * (bug ticket) plus the feature. With `workspaceFiles`, the codebase tour is checked too
 * (short, names ≥ 2 workspace files/folders).
 */
export function briefStructureIssues(
  brief: string,
  opts: { minTasks: number; testCommand: string; workspaceFiles?: Iterable<string> },
): string[] {
  const issues: string[] = [];
  const lines = brief.split('\n');
  const hs = headings(lines);
  if (!hs.some((h) => h.level === 1)) issues.push('missing the "# <title>" heading');

  const h2 = hs.filter((h) => h.level === 2);
  let cursor = -1;
  const found = new Map<string, Heading>();
  for (const s of BRIEF_SECTIONS) {
    const idx = h2.findIndex((h) => s.match.test(h.text));
    if (idx === -1) {
      issues.push(`missing the "## ${s.heading}" section`);
      continue;
    }
    if (idx < cursor) issues.push(`"## ${s.heading}" is out of order`);
    cursor = Math.max(cursor, idx);
    found.set(s.heading, h2[idx]!);
  }

  /** Lines of the `##` section starting at `h`, up to the next `##` (or `#`). */
  const sectionBody = (h: Heading): string[] => {
    const next = hs.find((x) => x.line > h.line && x.level <= 2);
    return lines.slice(h.line + 1, next ? next.line : lines.length);
  };

  const tasksHeading = found.get('Your tasks');
  if (tasksHeading) {
    const body = sectionBody(tasksHeading);
    const starts: { n: number; at: number }[] = [];
    let fenced = false;
    body.forEach((l, at) => {
      if (/^\s*(```|~~~)/.test(l)) fenced = !fenced;
      const m = fenced ? null : TASK_HEADING.exec(l);
      if (m) starts.push({ n: Number(m[1]), at });
    });
    if (starts.length < opts.minTasks) {
      issues.push(
        `"## Your tasks" needs at least ${opts.minTasks} numbered "### Task N — …" items (one per reported problem plus the feature), got ${starts.length}`,
      );
    }
    starts.forEach((s, i) => {
      if (s.n !== i + 1) issues.push(`tasks must be numbered 1, 2, 3… in order (got Task ${s.n})`);
      const end = starts[i + 1]?.at ?? body.length;
      if (!body.slice(s.at + 1, end).some((l) => DONE_WHEN.test(l))) {
        issues.push(`Task ${s.n} has no "**Done when:**" line`);
      }
    });
  }

  // Codebase tour: short, and it names the few files to start from (entry point, core logic,
  // tests) so the candidate finds their way in minutes.
  const tour = found.get("What you're working on");
  if (tour && opts.workspaceFiles) {
    const body = sectionBody(tour).filter((l) => l.trim() !== '');
    if (body.length > TOUR_MAX_LINES)
      issues.push(
        `"## What you're working on" must be a short orientation (≤ ${TOUR_MAX_LINES} lines, got ${body.length})`,
      );
    const named = tourFiles(body.join('\n'), opts.workspaceFiles);
    if (named.length < 2)
      issues.push(
        `"## What you're working on" must point at the 2–4 files to start from (entry point, core logic, tests) by their workspace path`,
      );
  }

  const run = found.get('How to run and test');
  if (run && opts.testCommand && !sectionBody(run).join('\n').includes(opts.testCommand)) {
    issues.push(`"## How to run and test" must give the test command \`${opts.testCommand}\``);
  }
  return [...new Set(issues)];
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** Wording that tells the candidate the bugs were put there on purpose. */
const GIVEAWAY =
  /\bplanted\b|\b(deliberate|intentional)(ly)?\s+(introduced|placed|inserted|added|hidden|broken|wrong|buggy)\b|\b(deliberate|intentional)(ly)?\s+(bugs?|errors?|mistakes?|defects?|flaws?)\b|\b(bugs?|errors?|mistakes?|defects?)\s+(were|was|have been|has been)\s+(deliberately|intentionally|purposely)\b/i;

/**
 * Hidden data found in a candidate-facing brief (empty = OK): bug ids, hint ladder entries,
 * bug mechanisms, hidden test file names, giveaway wording. "Left open on purpose" (deliberate
 * ambiguity in the feature) is allowed; "intentionally introduced bugs" is not.
 */
export function briefLeaks(
  brief: string,
  design: ProblemDesign,
  hiddenTestFiles: Iterable<string> = [],
): string[] {
  const flat = norm(brief);
  const leaks = new Set<string>();
  for (const b of design.bugs) {
    // Single short words ("rounding") may appear naturally; kebab ids never do.
    if ((b.id.includes('-') || b.id.length >= 12) && flat.includes(b.id.toLowerCase()))
      leaks.add(`bug id ${b.id}`);
    for (const hint of b.hints) {
      const h = norm(hint);
      if (h.length >= 12 && flat.includes(h)) leaks.add('a hint ladder entry');
    }
    const mech = norm(b.mechanism);
    if (mech.length >= 20 && flat.includes(mech)) leaks.add("a bug's mechanism");
  }
  if (flat.includes('hidden/')) leaks.add('a hidden path');
  for (const rel of hiddenTestFiles) {
    const base = path.posix.basename(rel).toLowerCase();
    if (base.length >= 6 && flat.includes(base)) leaks.add(`a hidden test file name (${base})`);
  }
  if (GIVEAWAY.test(flat)) leaks.add('a giveaway word (the bugs are presented as planted)');
  return [...leaks];
}
