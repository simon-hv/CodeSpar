/**
 * `pnpm validate <problem-dir|slug>... [--all] [--verbose]`
 *
 * Checks SPEC §3 validity of problem packages in Docker. Exit code 0 only if all are valid.
 */
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { initHostPaths } from '../hostPaths.js';
import { dockerAvailable } from '../problems/docker.js';
import { defaultProblemRoots, loadProblems } from '../problems/loader.js';
import { validateProblem } from '../problems/validate.js';

const USAGE = 'usage: pnpm validate <problem-dir|slug>... | --all  [--verbose]';

async function isDir(p: string) {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

/** Accepts a path (relative to where `pnpm validate` was typed) or a problem slug. */
async function resolveProblemDir(arg: string): Promise<string> {
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const direct = path.resolve(cwd, arg);
  if (await isDir(direct)) return direct;
  for (const root of defaultProblemRoots()) {
    const candidate = path.join(root.dir, arg);
    if (await isDir(candidate)) return candidate;
  }
  throw new Error(`problem not found: ${arg}`);
}

async function main() {
  // In Docker: validation containers bind-mount host paths (SPEC §4 "Running in Docker").
  await initHostPaths();
  const args = process.argv.slice(2);
  const verbose = args.includes('--verbose') || args.includes('-v');
  const all = args.includes('--all');
  const targets = args.filter((a) => !a.startsWith('-'));
  if (args.includes('--help') || args.includes('-h') || (!all && targets.length === 0)) {
    console.log(USAGE);
    return targets.length === 0 && !all ? 2 : 0;
  }
  if (!(await dockerAvailable())) {
    console.error(
      '✘ Docker daemon not reachable (is `docker` installed and are you in the docker group?)',
    );
    return 1;
  }

  const dirs = all
    ? [...(await loadProblems()).problems.values()].map((p) => p.dir)
    : await Promise.all(targets.map(resolveProblemDir));

  const results: Array<[string, boolean]> = [];
  for (const dir of dirs) {
    console.log(`\n▶ ${path.relative(process.env.INIT_CWD ?? process.cwd(), dir) || dir}`);
    const started = Date.now();
    const report = await validateProblem(dir, {
      log: (line) => console.log(`  ${line}`),
      onOutput: verbose ? (chunk) => process.stdout.write(chunk) : undefined,
    });
    const secs = ((Date.now() - started) / 1000).toFixed(0);
    console.log(`  ${report.valid ? '✅ VALID' : '❌ INVALID'} (${secs}s)`);
    results.push([report.id ?? dir, report.valid]);
  }
  if (results.length > 1) {
    console.log('\nSummary:');
    for (const [id, ok] of results) console.log(`  ${ok ? '✅' : '❌'} ${id}`);
  }
  return results.every(([, ok]) => ok) ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(`✘ ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  },
);
