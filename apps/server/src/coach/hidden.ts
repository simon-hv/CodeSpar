import type { ProblemBug, ProblemManifest } from '@mock-coding/shared';

/** Hidden text the coach must never echo back to the candidate. */
export interface ForbiddenCoachText {
  /** Every hidden bug id: naming any bug (the one asked about or another one) leaks hidden data. */
  hiddenIds: string[];
  /** Every hint rung the candidate has not been authorized for, plus interviewer-note text. */
  forbiddenLines: string[];
}

function normalizeLine(line: string): string {
  return line.replace(/\r/g, '').trim().replace(/\s+/g, ' ');
}

/** Substantive fragments (lines or sentences) that must not be echoed. */
function fragments(text: string): string[] {
  return text
    .split(/\r?\n|(?<=[.!?])\s+/)
    .map(normalizeLine)
    .filter((line) => line.length >= 8 && !/^#{1,6}\s/.test(line));
}

/**
 * Builds the forbidden-text set for one coach reply. The candidate is authorized for the
 * current rung only: rungs above it, every rung of any other bug, and all interviewer notes
 * are forbidden. The authorized rung itself is allowed (it may be paraphrased or quoted).
 */
export function forbiddenCoachText(
  manifest: ProblemManifest,
  bug: ProblemBug | undefined,
  level: number,
  notes: string,
): ForbiddenCoachText {
  const forbiddenLines = new Set<string>();
  for (const candidate of manifest.bugs) {
    const start = candidate === bug ? level + 1 : 0;
    for (let i = start; i < candidate.hints.length; i++) {
      const hint = candidate.hints[i];
      if (!hint) continue;
      for (const fragment of fragments(hint)) forbiddenLines.add(fragment);
    }
  }
  for (const fragment of fragments(notes)) forbiddenLines.add(fragment);

  return { hiddenIds: manifest.bugs.map((entry) => entry.id), forbiddenLines: [...forbiddenLines] };
}
