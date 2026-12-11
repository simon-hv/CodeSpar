import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { WorkspacePath, type FileEntry } from '@mock-coding/shared';

/**
 * Host-side access to a session workspace (the bind-mounted directory). The container user can
 * create anything in there, including symlinks pointing anywhere on the host, so every access:
 *  - rejects absolute paths, `..`/`.`/empty segments, backslashes and NUL bytes;
 *  - walks the path component by component with `lstat` and refuses any symlink;
 *  - opens the final file with O_NOFOLLOW.
 */

export class PathError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 404 | 409 | 413 | 415,
  ) {
    super(message);
  }
}

/** Directories hidden from the tree and the watcher (noise, never edited by hand). */
export const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.venv',
  'venv',
  'dist',
  'build',
  'coverage',
  '.next',
  '.vite',
]);

export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_TREE_ENTRIES = 5000;

export function isIgnoredPath(rel: string): boolean {
  return rel.split('/').some((seg) => IGNORED_DIRS.has(seg));
}

/**
 * Validates the shape of a workspace-relative path and returns its segments. Anything inside a
 * `.git` directory (the session's baseline repo) is off limits to the file API and the agent's
 * file tools: git's internals are only reachable through `git` in the container.
 */
export function parseWorkspacePath(rel: unknown): string[] {
  const parsed = WorkspacePath.safeParse(rel);
  if (!parsed.success) throw new PathError('invalid path', 400);
  const segments = parsed.data.split('/');
  if (segments.some((s: string) => s.toLowerCase() === '.git'))
    throw new PathError('.git is not accessible', 403);
  return segments;
}

/**
 * Resolves `rel` inside `root`, refusing symlinks on every existing component.
 * Returns the absolute host path and whether the target exists.
 */
export async function resolveInWorkspace(
  root: string,
  rel: unknown,
): Promise<{ abs: string; rel: string; exists: boolean; isDir: boolean }> {
  // "." is the workspace root (models often send it); "" stays invalid.
  const segments = rel === '.' ? [] : parseWorkspacePath(rel);
  const realRoot = await realpath(root);
  if (segments.length === 0) return { abs: realRoot, rel: '', exists: true, isDir: true };
  let current = realRoot;
  for (let i = 0; i < segments.length; i++) {
    current = path.join(current, segments[i]!);
    let st;
    try {
      st = await lstat(current);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return {
          abs: path.join(realRoot, ...segments),
          rel: segments.join('/'),
          exists: false,
          isDir: false,
        };
      }
      throw err;
    }
    if (st.isSymbolicLink()) throw new PathError('symlinks are not accessible', 403);
    const last = i === segments.length - 1;
    if (!last && !st.isDirectory()) throw new PathError('not a directory', 404);
    if (last)
      return { abs: current, rel: segments.join('/'), exists: true, isDir: st.isDirectory() };
  }
  /* c8 ignore next */
  throw new PathError('invalid path', 400);
}

/** Reads a UTF-8 text file. Refuses directories, symlinks, binaries and large files. */
export async function readWorkspaceFile(
  root: string,
  rel: unknown,
): Promise<{ rel: string; content: string }> {
  const target = await resolveInWorkspace(root, rel);
  if (!target.exists) throw new PathError('file not found', 404);
  if (target.isDir) throw new PathError('is a directory', 409);
  const fh = await openNoFollow(target.abs, constants.O_RDONLY);
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw new PathError('not a regular file', 409);
    if (st.size > MAX_FILE_BYTES) throw new PathError('file too large', 413);
    const buf = await fh.readFile();
    if (buf.includes(0)) throw new PathError('binary file', 415);
    return { rel: target.rel, content: buf.toString('utf8') };
  } finally {
    await fh.close();
  }
}

/** Current content of a file, or `null` if it does not exist (used for diffs). */
export async function readWorkspaceFileIfExists(root: string, rel: string): Promise<string | null> {
  try {
    return (await readWorkspaceFile(root, rel)).content;
  } catch (err) {
    if (err instanceof PathError && err.statusCode === 404) return null;
    if (err instanceof PathError && (err.statusCode === 415 || err.statusCode === 413)) return null;
    throw err;
  }
}

/**
 * Baseline of a workspace file: its content in the problem's public `workspace/` (what the
 * session was copied from), or `null` when it is not part of it. Mirrors `copyWorkspace`:
 * ignored dirs and symlinks were never copied, so they have no baseline (a symlink planted in
 * the problem workspace may point at `hidden/`: it is never followed). Same path rules as the
 * file API (`parseWorkspacePath` + `resolveInWorkspace`).
 */
export async function readBaselineFile(
  baselineRoot: string,
  rel: unknown,
): Promise<{ rel: string; content: string | null }> {
  const relPath = parseWorkspacePath(rel).join('/');
  if (isIgnoredPath(relPath)) return { rel: relPath, content: null };
  try {
    return { rel: relPath, content: (await readWorkspaceFile(baselineRoot, relPath)).content };
  } catch (err) {
    if (err instanceof PathError && [403, 404, 413, 415].includes(err.statusCode))
      return { rel: relPath, content: null };
    throw err;
  }
}

/** Writes a UTF-8 text file, creating missing parent directories (never through symlinks). */
export async function writeWorkspaceFile(
  root: string,
  rel: unknown,
  content: string,
): Promise<{ rel: string; size: number; created: boolean }> {
  const segments = parseWorkspacePath(rel);
  const size = Buffer.byteLength(content, 'utf8');
  if (size > MAX_FILE_BYTES) throw new PathError('file too large', 413);
  // Create parents one level at a time, re-checking each with lstat.
  for (let i = 1; i < segments.length; i++) {
    const dir = await resolveInWorkspace(root, segments.slice(0, i).join('/'));
    if (!dir.exists) await mkdir(dir.abs);
    else if (!dir.isDir) throw new PathError('parent is not a directory', 409);
  }
  const target = await resolveInWorkspace(root, segments.join('/'));
  if (target.isDir) throw new PathError('is a directory', 409);
  const fh = await openNoFollow(
    target.abs,
    constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC,
  );
  try {
    await fh.writeFile(content, 'utf8');
  } finally {
    await fh.close();
  }
  return { rel: target.rel, size, created: !target.exists };
}

async function openNoFollow(abs: string, flags: number) {
  try {
    return await open(abs, flags | constants.O_NOFOLLOW, 0o644);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ELOOP')
      throw new PathError('symlinks are not accessible', 403);
    throw err;
  }
}

/**
 * Collects workspace-relative paths of the regular files under `dirAbs` (an absolute directory
 * already resolved inside `rootAbs`), alphabetically, depth-first. Skips ignored directories,
 * symlinks and special files. Returns false when `limit` was reached (listing incomplete).
 * Shared by the agent's `grep`/`list_files` tools and the Search view.
 */
export async function walkWorkspaceFiles(
  rootAbs: string,
  dirAbs: string,
  out: string[],
  limit: number,
): Promise<boolean> {
  let entries;
  try {
    entries = await readdir(dirAbs, { withFileTypes: true });
  } catch {
    return true;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (out.length >= limit) return false;
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      if (!(await walkWorkspaceFiles(rootAbs, path.join(dirAbs, entry.name), out, limit)))
        return false;
    } else if (entry.isFile()) {
      out.push(path.relative(rootAbs, path.join(dirAbs, entry.name)).split(path.sep).join('/'));
    }
    // symlinks and special files are skipped (they are not workspace content)
  }
  return true;
}

/** Flat, sorted listing of the workspace. Skips symlinks and ignored directories. */
export async function listWorkspace(
  root: string,
): Promise<{ entries: FileEntry[]; truncated: boolean }> {
  const realRoot = await realpath(root);
  const entries: FileEntry[] = [];
  let truncated = false;
  const walk = async (relDir: string): Promise<void> => {
    const dirents = await readdir(path.join(realRoot, relDir), { withFileTypes: true });
    dirents.sort((a, b) => a.name.localeCompare(b.name));
    for (const d of dirents) {
      if (entries.length >= MAX_TREE_ENTRIES) {
        truncated = true;
        return;
      }
      const rel = relDir ? `${relDir}/${d.name}` : d.name;
      if (d.isDirectory()) {
        if (IGNORED_DIRS.has(d.name)) continue;
        entries.push({ path: rel, type: 'dir' });
        await walk(rel);
      } else if (d.isFile()) {
        const st = await lstat(path.join(realRoot, rel)).catch(() => null);
        if (st?.isFile()) entries.push({ path: rel, type: 'file', size: st.size });
      }
      // symlinks, sockets, fifos… are not listed
    }
  };
  await walk('');
  return { entries, truncated };
}
