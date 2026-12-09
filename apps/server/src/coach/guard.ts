/**
 * Anti-spoiler guard for coach replies (SPEC §7).
 *
 * The coach may not hand over the fix: no code blocks, no patches, and no line copied from
 * `hidden/solution.patch`. `guardReply` is a pure, unit-tested check; the service rejects and
 * regenerates a reply that fails, and falls back to a process-only hint when every attempt
 * fails.
 */

export type GuardReason = 'code_block' | 'patch' | 'solution_line' | 'hidden_id' | 'forbidden_text';

export interface GuardVerdict {
  ok: boolean;
  reason?: GuardReason;
}

export interface GuardOptions {
  /** Hidden bug ids that must never appear in a reply (any bug, not only the target one). */
  hiddenIds?: string[];
  /** Hint rungs the candidate is not authorized for and interviewer-note text. */
  forbiddenLines?: string[];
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

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Returns `{ ok: true }` for a safe reply, otherwise the reason it must be regenerated.
 * Checks run cheapest-first: fences, patch markers, fix lines, hidden bug ids, then the
 * unauthorized rungs and interviewer notes.
 */
export function guardReply(
  text: string,
  solutionPatch: string,
  options: GuardOptions = {},
): GuardVerdict {
  if (FENCE.test(text)) return { ok: false, reason: 'code_block' };
  if (PATCH_MARKERS.some((re) => re.test(text))) return { ok: false, reason: 'patch' };

  const fixLines = extractFixLines(solutionPatch);
  if (fixLines.length > 0) {
    for (const raw of text.split(/\r?\n/)) {
      const line = normalizeLine(raw);
      if (!line) continue;
      for (const fix of fixLines) {
        if (line === fix || (fix.length >= 8 && line.includes(fix))) {
          return { ok: false, reason: 'solution_line' };
        }
      }
    }
  }

  for (const id of options.hiddenIds ?? []) {
    if (new RegExp(`\\b${escapeRegExp(id)}\\b`, 'i').test(text)) {
      return { ok: false, reason: 'hidden_id' };
    }
  }

  for (const forbidden of options.forbiddenLines ?? []) {
    const needle = normalizeLine(forbidden);
    if (needle.length < 8) continue;
    for (const raw of text.split(/\r?\n/)) {
      const line = normalizeLine(raw);
      if (!line) continue;
      if (line === needle || line.includes(needle)) {
        return { ok: false, reason: 'forbidden_text' };
      }
    }
  }

  return { ok: true };
}
