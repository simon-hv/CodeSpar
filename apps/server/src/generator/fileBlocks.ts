import path from 'node:path';

/**
 * Model ↔ generator file exchange. The model writes whole files between markers (no JSON
 * escaping of code, no fragile patches):
 *
 *   <<<FILE src/money.ts>>>
 *   ...content...
 *   <<<END FILE>>>
 *   <<<DELETE src/old.ts>>>
 */

export type FileMap = Map<string, string>;

export interface ParsedBlocks {
  files: FileMap;
  deletes: Set<string>;
}

const BLOCK = /^<<<FILE (.+?)>>>[ \t]*\r?\n([\s\S]*?)^<<<END FILE>>>[ \t]*$/gm;
const DELETE = /^<<<DELETE (.+?)>>>[ \t]*$/gm;

/** Relative POSIX path, no `..`, no absolute, no hidden traversal tricks. */
export function safeRelPath(p: string): string {
  const trimmed = p.trim().replace(/\\/g, '/');
  if (!trimmed || trimmed.startsWith('/') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new Error(`unsafe path: ${p}`);
  }
  const norm = path.posix.normalize(trimmed);
  if (norm === '.' || norm.startsWith('../') || norm === '..' || norm.split('/').includes('..')) {
    throw new Error(`unsafe path: ${p}`);
  }
  if (norm.split('/').some((seg) => seg === '.git' || seg === 'node_modules')) {
    throw new Error(`forbidden path: ${p}`);
  }
  return norm;
}

/** Unsafe paths (absolute, `..`, .git…) are skipped and reported in `rejected`. */
export function parseFileBlocks(text: string): ParsedBlocks & { rejected: string[] } {
  const files: FileMap = new Map();
  const deletes = new Set<string>();
  const rejected: string[] = [];
  const safe = (p: string) => {
    try {
      return safeRelPath(p);
    } catch {
      rejected.push(p);
      return null;
    }
  };
  for (const m of text.matchAll(BLOCK)) {
    const rel = safe(m[1] ?? '');
    if (!rel) continue;
    let content = m[2] ?? '';
    // A model sometimes wraps the content in a markdown fence inside the block.
    const fenced = content.match(/^```[\w-]*\r?\n([\s\S]*?)\r?\n```\s*$/);
    if (fenced) content = `${fenced[1]}\n`;
    files.set(rel, content);
  }
  for (const m of text.matchAll(DELETE)) {
    const rel = safe(m[1] ?? '');
    if (rel) deletes.add(rel);
  }
  return { files, deletes, rejected };
}

export function formatFileBlocks(files: Iterable<[string, string]>): string {
  const out: string[] = [];
  for (const [rel, content] of files) {
    out.push(
      `<<<FILE ${rel}>>>\n${content.endsWith('\n') ? content : `${content}\n`}<<<END FILE>>>`,
    );
  }
  return out.join('\n\n');
}

/** First JSON object in a reply (tolerates ```json fences and prose around it). */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*\n([\s\S]*?)\n```/);
  const candidate = fenced?.[1] ?? text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('no JSON object in the reply');
  return JSON.parse(candidate.slice(start, end + 1));
}
