/**
 * Anti-spoiler guard for coach replies (SPEC §7).
 *
 * The coach may not hand over the fix: no code blocks, no patches, and no line copied from
 * `hidden/solution.patch`. `guardReply` is a pure, unit-tested check; the service rejects and
 * regenerates a reply that fails, and falls back to a process-only hint when every attempt
 * fails.
 */

export type GuardReason = 'code_block' | 'patch' | 'solution_line';

export interface GuardVerdict {
  ok: boolean;
  reason?: GuardReason;
}

/** Any fenced code block (``` or ~~~), including the closing fence. */
const FENCE = /^ {0,3}(`{3,}|~{3,})/m;

/** Unified-diff / git-patch signatures. */
const PATCH_MARKERS = [
  /^diff --git /m,
  /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m,
  /^--- a\//m,
  /^\+\+\+ b\//m,
];

/** Normalizes one line for comparison: CRLF, indentation and runs of spaces. */
export function normalizeLine(line: string): string {
  return line.replace(/\r/g, '').trim().replace(/\s+/g, ' ');
}

/**
 * The lines the solution adds or removes (patch headers and context lines excluded). These are
 * the strings the coach must not echo back.
 */
export function extractFixLines(solutionPatch: string): string[] {
  const lines = new Set<string>();
  for (const raw of solutionPatch.split(/\r?\n/)) {
    if (!raw.startsWith('+') && !raw.startsWith('-')) continue;
    if (raw.startsWith('+++') || raw.startsWith('---')) continue; // file headers
    const line = normalizeLine(raw.slice(1));
    if (line.length < 8) continue;
    // Pure punctuation/braces are not meaningful fix lines.
    if (/^[{}[\]();:,.=\s]+$/.test(line)) continue;
    lines.add(line);
  }
  return [...lines];
}

/**
 * Returns `{ ok: true }` for a safe reply, otherwise the reason it must be regenerated.
 * Checks run cheapest-first: fences, patch markers, then fix lines.
 */
export function guardReply(text: string, solutionPatch: string): GuardVerdict {
  if (FENCE.test(text)) return { ok: false, reason: 'code_block' };
  if (PATCH_MARKERS.some((re) => re.test(text))) return { ok: false, reason: 'patch' };

  const fixLines = extractFixLines(solutionPatch);
  if (fixLines.length === 0) return { ok: true };

  for (const raw of text.split(/\r?\n/)) {
    const line = normalizeLine(raw);
    if (!line) continue;
    for (const fix of fixLines) {
      if (line === fix || (fix.length >= 8 && line.includes(fix))) {
        return { ok: false, reason: 'solution_line' };
      }
    }
  }
  return { ok: true };
}
