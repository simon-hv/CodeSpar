import { realpath } from 'node:fs/promises';
import type { SearchFileResult, SearchMatch, SearchResponse } from '@mock-coding/shared';
import { readWorkspaceFile, walkWorkspaceFiles } from './paths.js';

/**
 * Project-wide search for the Search view (VS Code style). Runs on the host side of the
 * workspace bind mount, exactly like the agent's `grep` tool: the walk only descends into the
 * session workspace (no symlinks, ignored dirs skipped) and every file is read with the
 * symlink-refusing, O_NOFOLLOW `readWorkspaceFile` (binary and > 2 MB files are skipped).
 */

export class SearchError extends Error {
  readonly statusCode = 400;
}

export interface SearchOptions {
  query: string;
  regex: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
}

export interface SearchLimits {
  maxMatches: number;
  maxFiles: number;
  /** Wall-clock budget; checked between files. */
  timeBudgetMs: number;
  /** Longer lines are only searched in their first `maxLineLength` characters. */
  maxLineLength: number;
}

export const DEFAULT_SEARCH_LIMITS: SearchLimits = {
  maxMatches: 2000,
  maxFiles: 5000,
  timeBudgetMs: 3000,
  maxLineLength: 10_000,
};

const PREVIEW_MAX = 240;
/** Context kept before the match so it stays visible in a narrow side bar. */
const PREVIEW_BEFORE = 24;

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function buildSearchRegex(opts: SearchOptions): RegExp {
  let source = opts.regex ? opts.query : escapeRegex(opts.query);
  // Whole word = not preceded/followed by a word character (also works when the query starts
  // or ends with punctuation, unlike a plain \b).
  if (opts.wholeWord) source = `(?<![\\w$])(?:${source})(?![\\w$])`;
  try {
    return new RegExp(source, opts.caseSensitive ? 'g' : 'gi');
  } catch {
    throw new SearchError('invalid regular expression');
  }
}

/** A window of `line` around [start, start+length), with the match offset inside it. */
function preview(line: string, start: number, length: number): { text: string; at: number } {
  let from = 0;
  // Drop leading indentation (like VS Code) unless the match is in it.
  const indent = line.length - line.trimStart().length;
  if (indent <= start) from = indent;
  if (start - from > PREVIEW_BEFORE) from = start - PREVIEW_BEFORE;
  const to = Math.min(line.length, Math.max(from + PREVIEW_MAX, start + length));
  const prefix = from > indent ? '…' : '';
  const suffix = to < line.length ? '…' : '';
  return { text: prefix + line.slice(from, to) + suffix, at: prefix.length + start - from };
}

export async function searchWorkspace(
  workspaceDir: string,
  opts: SearchOptions,
  limits: SearchLimits = DEFAULT_SEARCH_LIMITS,
): Promise<SearchResponse> {
  const regex = buildSearchRegex(opts);
  const root = await realpath(workspaceDir);
  const paths: string[] = [];
  let truncated = !(await walkWorkspaceFiles(root, root, paths, limits.maxFiles));
  const deadline = Date.now() + limits.timeBudgetMs;

  const files: SearchFileResult[] = [];
  let total = 0;
  for (const rel of paths) {
    if (total >= limits.maxMatches || Date.now() > deadline) {
      truncated = true;
      break;
    }
    let content: string;
    try {
      content = (await readWorkspaceFile(root, rel)).content;
    } catch {
      continue; // vanished, symlink swapped in, binary or too large
    }
    const matches: SearchMatch[] = [];
    const lines = content.split('\n');
    for (let i = 0; i < lines.length && total < limits.maxMatches; i++) {
      let line = lines[i]!;
      if (line.endsWith('\r')) line = line.slice(0, -1);
      const searched =
        line.length > limits.maxLineLength ? line.slice(0, limits.maxLineLength) : line;
      regex.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = regex.exec(searched)) !== null) {
        if (m[0].length === 0) {
          // Zero-length match (e.g. `^`, `x*`): not useful in a results list; step past it.
          regex.lastIndex++;
          continue;
        }
        const p = preview(line, m.index, m[0].length);
        matches.push({
          line: i + 1,
          column: m.index + 1,
          length: m[0].length,
          preview: p.text,
          previewStart: p.at,
        });
        total++;
        if (total >= limits.maxMatches) {
          truncated = true;
          break;
        }
      }
    }
    if (matches.length > 0) files.push({ path: rel, matches });
  }
  return { files, totalMatches: total, truncated };
}
