import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProblemManifest, type ProblemSource } from '@mock-coding/shared';
import { parse as parseYaml } from 'yaml';

/** Repo root (apps/server/src/problems → ../../../..). Override with MOCK_CODING_ROOT. */
export const REPO_ROOT = path.resolve(
  process.env.MOCK_CODING_ROOT ?? fileURLToPath(new URL('../../../../', import.meta.url)),
);

export interface ProblemRoot {
  dir: string;
  source: ProblemSource;
}

/** Seeds (committed) first: on an id collision the seed wins. */
export function defaultProblemRoots(root = REPO_ROOT): ProblemRoot[] {
  return [
    { dir: path.join(root, 'problems'), source: 'seed' },
    { dir: path.join(root, 'data', 'problems'), source: 'generated' },
  ];
}

/** A loaded problem. SERVER-SIDE ONLY: `manifest` and `dir` give access to hidden data. */
export interface LoadedProblem {
  manifest: ProblemManifest;
  dir: string;
  source: ProblemSource;
}

export interface LoadIssue {
  dir: string;
  error: string;
}

export interface LoadResult {
  problems: Map<string, LoadedProblem>;
  issues: LoadIssue[];
}

async function isDir(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

/** Parses and validates `<dir>/problem.yaml`. Throws with a readable message. */
export async function readManifest(dir: string): Promise<ProblemManifest> {
  const raw = await readFile(path.join(dir, 'problem.yaml'), 'utf8');
  const parsed = ProblemManifest.safeParse(parseYaml(raw));
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    throw new Error(`invalid problem.yaml: ${details}`);
  }
  return parsed.data;
}

/** Scans the problem roots. Invalid packages are reported in `issues`, never thrown. */
export async function loadProblems(roots = defaultProblemRoots()): Promise<LoadResult> {
  const problems = new Map<string, LoadedProblem>();
  const issues: LoadIssue[] = [];
  for (const root of roots) {
    if (!(await isDir(root.dir))) continue;
    const entries = await readdir(root.dir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const dir = path.join(root.dir, entry.name);
      try {
        const manifest = await readManifest(dir);
        if (!(await isDir(path.join(dir, 'workspace')))) throw new Error('missing workspace/');
        await stat(path.join(dir, 'brief.md'));
        if (problems.has(manifest.id)) {
          throw new Error(`duplicate id "${manifest.id}" (already loaded from ${problems.get(manifest.id)?.dir})`);
        }
        problems.set(manifest.id, { manifest, dir, source: root.source });
      } catch (err) {
        issues.push({ dir, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }
  return { problems, issues };
}

/** Candidate-facing brief. Only ever reads `<dir>/brief.md`. */
export async function readBrief(problem: LoadedProblem): Promise<string> {
  return readFile(path.join(problem.dir, 'brief.md'), 'utf8');
}
