import { execFile } from 'node:child_process';
import { cp, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { buildProblemImage, runInContainer, tail } from './docker.js';
import { readManifest, type LoadedProblem } from './loader.js';

const execFileAsync = promisify(execFile);

export interface ValidationStep {
  name: string;
  ok: boolean;
  detail: string;
  /** Tail of the command output (on failure, or for test runs). */
  output?: string;
}

export interface ValidationReport {
  problemDir: string;
  id?: string;
  valid: boolean;
  steps: ValidationStep[];
}

export interface TestSummary {
  passed: number;
  failed: number;
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

/** Best-effort pass/fail counts from vitest/jest or pytest output (null when unknown). */
export function parseTestSummary(output: string): TestSummary | null {
  const text = output.replace(ANSI, '');
  // vitest: "Tests  2 failed | 10 passed (12)" ; jest: "Tests:       2 failed, 10 passed, 12 total"
  const js = [...text.matchAll(/^\s*Tests:?\s+(.+)$/gm)].at(-1)?.[1];
  // pytest: "==== 2 failed, 10 passed in 0.12s ====" (or without the rulers with -q)
  const py = [
    ...text.matchAll(/^=*\s*(\d+ (?:passed|failed|errors?|skipped)\b.*?) in [\d.]+s\b.*$/gm),
  ].at(-1)?.[1];
  const line = js ?? py;
  if (!line) return null;
  const count = (re: RegExp) => Number(line.match(re)?.[1] ?? 0);
  return {
    passed: count(/(\d+) passed/),
    failed: count(/(\d+) failed/) + count(/(\d+) errors?\b/),
  };
}

const fmt = (s: TestSummary | null) => (s ? `${s.failed} failed, ${s.passed} passed` : 'counts unknown');

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** `git apply` outside any repository (ceiling dirs stop it from finding the repo above). */
async function applyPatch(dir: string, patchFile: string): Promise<void> {
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(dir) };
  await execFileAsync('git', ['apply', '--check', patchFile], { cwd: dir, env });
  await execFileAsync('git', ['apply', '--whitespace=nowarn', patchFile], { cwd: dir, env });
}

export interface ValidateOptions {
  log?: (line: string) => void;
  /** Stream docker build / test output. */
  onOutput?: (chunk: string) => void;
  testTimeoutMs?: number;
  /** How long `commands.run` may run before it counts as a long-running server. */
  runTimeoutMs?: number;
}

/** `commands.run` smoke check: a CLI demo exits 0 before this; a server is still up. */
const RUN_SMOKE_MS = 20_000;

/**
 * SPEC §3 validity, in Docker: image builds; visible tests run and ≥1 fails on the pristine
 * workspace; `commands.run` (if any) exits 0 or keeps running on the pristine workspace; after
 * hidden/solution.patch, visible then visible + hidden tests all pass.
 */
export async function validateProblem(
  problemDir: string,
  opts: ValidateOptions = {},
): Promise<ValidationReport> {
  const log = opts.log ?? (() => undefined);
  const report: ValidationReport = { problemDir, valid: false, steps: [] };
  const step = (s: ValidationStep) => {
    report.steps.push(s);
    log(`${s.ok ? '✔' : '✘'} ${s.name}: ${s.detail}`);
    if (!s.ok && s.output) log(indent(s.output));
    return s.ok;
  };

  // 1. Package structure + manifest.
  let problem: LoadedProblem;
  try {
    const manifest = await readManifest(problemDir);
    report.id = manifest.id;
    problem = { manifest, dir: problemDir, source: 'seed' };
    const missing: string[] = [];
    for (const rel of ['brief.md', 'workspace', 'hidden/solution.patch', 'hidden/notes.md']) {
      if (!(await exists(path.join(problemDir, rel)))) missing.push(rel);
    }
    const hiddenTests = path.join(problemDir, 'hidden', 'tests');
    if (!(await exists(hiddenTests)) || (await readdir(hiddenTests)).length === 0) {
      missing.push('hidden/tests/ (non-empty)');
    }
    if (await exists(path.join(problemDir, 'workspace', manifest.grading.hidden_tests_dest))) {
      throw new Error(`workspace already contains ${manifest.grading.hidden_tests_dest}`);
    }
    if (missing.length) throw new Error(`missing ${missing.join(', ')}`);
    step({ name: 'package', ok: true, detail: `${manifest.id} (${manifest.language})` });
  } catch (err) {
    step({ name: 'package', ok: false, detail: errMsg(err) });
    return report;
  }

  const { manifest } = problem;
  const tmp = await mkdtemp(path.join(tmpdir(), `codespar-validate-${manifest.id}-`));
  try {
    // 2. Image.
    let image: string;
    try {
      log('… building image (cached when unchanged)');
      const built = await buildProblemImage(problem, { onOutput: opts.onOutput });
      image = built.tag;
      step({ name: 'image', ok: true, detail: `${built.tag}${built.cached ? ' (cached)' : ''}` });
    } catch (err) {
      step({ name: 'image', ok: false, detail: errMsg(err) });
      return report;
    }

    const run = (workspaceDir: string, command: string) =>
      runInContainer({
        image,
        workspaceDir,
        command,
        network: manifest.runtime.network,
        timeoutMs: opts.testTimeoutMs,
        onOutput: opts.onOutput,
      });

    // 3. Pristine workspace: tests must run and at least one must fail.
    const pristine = path.join(tmp, 'pristine');
    await cp(path.join(problemDir, 'workspace'), pristine, { recursive: true });
    log(`… pristine: ${manifest.commands.test}`);
    const r1 = await run(pristine, manifest.commands.test);
    const s1 = parseTestSummary(r1.output);
    const ranAndFailed =
      !r1.timedOut && r1.code !== 0 && r1.code < 126 && (s1 === null || s1.failed > 0);
    if (
      !step({
        name: 'pristine visible tests fail',
        ok: ranAndFailed,
        detail: r1.timedOut
          ? 'timed out'
          : r1.code === 0
            ? 'all visible tests pass on the pristine workspace (nothing to fix?)'
            : `exit ${r1.code}, ${fmt(s1)}`,
        output: tail(r1.output),
      })
    ) {
      return report;
    }

    // 3b. Run command (the session's Run button) on the pristine workspace: it must exit 0
    // (CLI demo) or still be running after a few seconds (server). A usage error or crash
    // right away means the Run button is broken for the candidate.
    if (manifest.commands.run) {
      log(`… pristine: ${manifest.commands.run}`);
      const rr = await runInContainer({
        image,
        workspaceDir: pristine,
        command: manifest.commands.run,
        network: manifest.runtime.network,
        timeoutMs: opts.runTimeoutMs ?? RUN_SMOKE_MS,
        onOutput: opts.onOutput,
      });
      if (
        !step({
          name: 'run command works',
          ok: rr.timedOut || rr.code === 0,
          detail: rr.timedOut
            ? `still running after ${Math.round((opts.runTimeoutMs ?? RUN_SMOKE_MS) / 1000)} s (server)`
            : `\`${manifest.commands.run}\` exit ${rr.code}${rr.code === 0 ? '' : ' (must exit 0 or keep running as a server)'}`,
          output: tail(rr.output),
        })
      ) {
        return report;
      }
    }

    // 4. Apply the reference solution.
    const solved = path.join(tmp, 'solved');
    await cp(path.join(problemDir, 'workspace'), solved, { recursive: true });
    try {
      await applyPatch(solved, path.join(problemDir, 'hidden', 'solution.patch'));
      step({ name: 'solution.patch applies', ok: true, detail: 'clean' });
    } catch (err) {
      step({ name: 'solution.patch applies', ok: false, detail: errMsg(err) });
      return report;
    }

    // 5. Visible tests on the solved workspace.
    log(`… solved: ${manifest.commands.test}`);
    const r2 = await run(solved, manifest.commands.test);
    const s2 = parseTestSummary(r2.output);
    if (
      !step({
        name: 'solved visible tests pass',
        ok: r2.code === 0 && !r2.timedOut,
        detail: r2.timedOut ? 'timed out' : `exit ${r2.code}, ${fmt(s2)}`,
        output: tail(r2.output),
      })
    ) {
      return report;
    }

    // 6. Visible + hidden tests on the solved workspace.
    await cp(
      path.join(problemDir, 'hidden', 'tests'),
      path.join(solved, manifest.grading.hidden_tests_dest),
      { recursive: true },
    );
    const gradeCmd = manifest.grading.command ?? manifest.commands.test;
    log(`… solved + hidden tests: ${gradeCmd}`);
    const r3 = await run(solved, gradeCmd);
    const s3 = parseTestSummary(r3.output);
    const moreTests = !s2 || !s3 || s3.passed > s2.passed;
    step({
      name: 'solved visible + hidden tests pass',
      ok: r3.code === 0 && !r3.timedOut && moreTests,
      detail: r3.timedOut
        ? 'timed out'
        : !moreTests
          ? `hidden tests were not picked up (${fmt(s3)}; check grading.hidden_tests_dest)`
          : `exit ${r3.code}, ${fmt(s3)}`,
      output: tail(r3.output),
    });
    report.valid = report.steps.every((s) => s.ok);
    return report;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

function errMsg(err: unknown): string {
  if (err && typeof err === 'object' && 'stderr' in err && typeof err.stderr === 'string' && err.stderr) {
    return err.stderr.trim();
  }
  return err instanceof Error ? err.message : String(err);
}

function indent(text: string): string {
  return text
    .split('\n')
    .map((l) => `    │ ${l}`)
    .join('\n');
}
