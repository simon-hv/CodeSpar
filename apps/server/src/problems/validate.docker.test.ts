/**
 * Docker integration tests for `validateProblem`. Slow (builds images): opt in with
 * `pnpm test:docker` (DOCKER_TESTS=1). Skipped when Docker is unreachable.
 */
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dockerAvailable } from './docker.js';
import { defaultProblemRoots, loadProblems } from './loader.js';
import { validateProblem } from './validate.js';

const enabled = process.env.DOCKER_TESTS === '1' && (await dockerAvailable());

const manifest = (run = 'python calc.py') => `
id: tiny-calc
title: Tiny calc
language: python
difficulty: easy
duration_minutes: 10
runtime:
  image: python:3.13-slim
commands:
  test: python -m unittest discover -s tests -t . -v
  run: ${JSON.stringify(run)}
`;

const PATCH_OK = `diff --git a/calc.py b/calc.py
--- a/calc.py
+++ b/calc.py
@@ -1,2 +1,2 @@
 def add(a, b):
-    return a - b
+    return a + b
`;

const PATCH_NOOP = `diff --git a/calc.py b/calc.py
--- a/calc.py
+++ b/calc.py
@@ -1,2 +1,2 @@
-def add(a, b):
+def add(a, b):  # looked at it
     return a - b
`;

async function fixture(
  root: string,
  name: string,
  opts: { calc: string; patch: string; run?: string },
) {
  const dir = path.join(root, name);
  await mkdir(path.join(dir, 'workspace', 'tests'), { recursive: true });
  await mkdir(path.join(dir, 'hidden', 'tests'), { recursive: true });
  await writeFile(path.join(dir, 'problem.yaml'), manifest(opts.run));
  await writeFile(path.join(dir, 'brief.md'), '# Tiny calc\n');
  await writeFile(path.join(dir, 'workspace', 'calc.py'), opts.calc);
  await writeFile(path.join(dir, 'workspace', 'tests', '__init__.py'), '');
  await writeFile(
    path.join(dir, 'workspace', 'tests', 'test_calc.py'),
    'import unittest\nfrom calc import add\n\nclass T(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n',
  );
  await writeFile(path.join(dir, 'hidden', 'tests', '__init__.py'), '');
  await writeFile(
    path.join(dir, 'hidden', 'tests', 'test_more.py'),
    'import unittest\nfrom calc import add\n\nclass H(unittest.TestCase):\n    def test_neg(self):\n        self.assertEqual(add(-2, 2), 0)\n',
  );
  await writeFile(path.join(dir, 'hidden', 'solution.patch'), opts.patch);
  await writeFile(path.join(dir, 'hidden', 'notes.md'), 'notes\n');
  return dir;
}

function leftoverContainers(): string {
  return execFileSync('docker', ['ps', '-aq', '--filter', 'label=codespar.validate=1'])
    .toString()
    .trim();
}

describe.skipIf(!enabled)('validateProblem (docker)', () => {
  let tmp: string;

  beforeAll(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'codespar-validate-test-'));
  });

  afterAll(async () => {
    await rm(tmp, { recursive: true, force: true });
    expect(leftoverContainers()).toBe('');
  });

  it('accepts a valid package', async () => {
    const dir = await fixture(tmp, 'ok', { calc: 'def add(a, b):\n    return a - b\n', patch: PATCH_OK });
    const report = await validateProblem(dir);
    expect(report.steps.map((s) => [s.name, s.ok])).toEqual([
      ['package', true],
      ['image', true],
      ['pristine visible tests fail', true],
      ['run command works', true],
      ['solution.patch applies', true],
      ['solved visible tests pass', true],
      ['solved visible + hidden tests pass', true],
    ]);
    expect(report.valid).toBe(true);
  }, 300_000);

  it('rejects a run command that exits with an error (usage error, crash)', async () => {
    const dir = await fixture(tmp, 'bad-run', {
      calc: 'def add(a, b):\n    return a - b\n',
      patch: PATCH_OK,
      run: 'python -c "import sys; print(\'usage: calc <cmd>\'); sys.exit(2)"',
    });
    const report = await validateProblem(dir);
    expect(report.valid).toBe(false);
    expect(report.steps.at(-1)).toMatchObject({ name: 'run command works', ok: false });
    expect(report.steps.at(-1)?.detail).toContain('exit 2');
  }, 300_000);

  it('accepts a run command that keeps running (server)', async () => {
    const dir = await fixture(tmp, 'server-run', {
      calc: 'def add(a, b):\n    return a - b\n',
      patch: PATCH_OK,
      run: 'python -m http.server 8000 --bind 127.0.0.1',
    });
    const report = await validateProblem(dir, { runTimeoutMs: 3_000 });
    expect(report.steps.find((s) => s.name === 'run command works')).toMatchObject({
      ok: true,
      detail: expect.stringContaining('still running'),
    });
    expect(report.valid).toBe(true);
  }, 300_000);

  it('rejects a package whose pristine tests already pass', async () => {
    const dir = await fixture(tmp, 'nothing-to-fix', {
      calc: 'def add(a, b):\n    return a + b\n',
      patch: PATCH_OK,
    });
    const report = await validateProblem(dir);
    expect(report.valid).toBe(false);
    expect(report.steps.at(-1)?.name).toBe('pristine visible tests fail');
  }, 300_000);

  it('rejects a package whose solution does not fix the tests', async () => {
    const dir = await fixture(tmp, 'bad-solution', {
      calc: 'def add(a, b):\n    return a - b\n',
      patch: PATCH_NOOP,
    });
    const report = await validateProblem(dir);
    expect(report.valid).toBe(false);
    expect(report.steps.at(-1)).toMatchObject({ name: 'solved visible tests pass', ok: false });
  }, 300_000);

  it('every committed seed problem is valid', async () => {
    const { problems } = await loadProblems(defaultProblemRoots().slice(0, 1));
    for (const problem of problems.values()) {
      const report = await validateProblem(problem.dir);
      expect(report.valid, `${problem.manifest.id}: ${JSON.stringify(report.steps)}`).toBe(true);
    }
  }, 1_200_000);
});
