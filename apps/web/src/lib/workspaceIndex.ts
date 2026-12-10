import type { FileEntry } from '@mock-coding/shared';

/**
 * Which workspace files are loaded as background Monaco models so go-to-definition can cross
 * files (TS worker for TS/JS, the Python resolver for Python). Capped so a big workspace does
 * not flood the browser or the server: seed problems are ≈ 10–40 files.
 */
export const INDEX_LIMITS = {
  maxFiles: 300,
  maxFileBytes: 256 * 1024,
  maxTotalBytes: 4 * 1024 * 1024,
} as const;

const INDEXED_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'mts',
  'cts',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'pyi',
]);

export function isIndexedSource(path: string): boolean {
  const name = path.split('/').pop() ?? path;
  const dot = name.lastIndexOf('.');
  return dot > 0 && INDEXED_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

export interface IndexSelection {
  paths: string[];
  /** Source files left out because of the caps. */
  skipped: number;
}

/** Source files to index, in tree order, within the caps. */
export function pickIndexedFiles(
  entries: readonly FileEntry[],
  limits: { maxFiles: number; maxFileBytes: number; maxTotalBytes: number } = INDEX_LIMITS,
): IndexSelection {
  const paths: string[] = [];
  let skipped = 0;
  let total = 0;
  for (const e of entries) {
    if (e.type !== 'file' || !isIndexedSource(e.path)) continue;
    const size = e.size ?? 0;
    if (
      size > limits.maxFileBytes ||
      paths.length >= limits.maxFiles ||
      total + size > limits.maxTotalBytes
    ) {
      skipped++;
      continue;
    }
    total += size;
    paths.push(e.path);
  }
  return { paths, skipped };
}

/** Monaco models live at `file:///workspace/<path>` (one per file, shared by tabs and index). */
export const MODEL_PREFIX = 'file:///workspace/';
export const modelUri = (path: string) => `${MODEL_PREFIX}${path}`;
/** Workspace-relative path of a model URI path (`/workspace/a/b.ts` → `a/b.ts`), else null. */
export function workspacePathOf(uriPath: string): string | null {
  return uriPath.startsWith('/workspace/') ? uriPath.slice('/workspace/'.length) : null;
}
