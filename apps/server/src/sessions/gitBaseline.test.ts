/**
 * The git baseline (SPEC §4) commits exactly the public workspace: the session copy of the
 * problem's `workspace/`, never `hidden/`. The script normally runs inside the session container;
 * here it runs against a real session copy with the host's git (skipped when git is missing).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BASELINE_AUTHOR, GIT_BASELINE_SCRIPT } from './container.js';
import { SessionManager, copyWorkspace } from './manager.js';
import { CANARY, fakeBackend, writeSessionFixture } from './testFixtures.js';

const hasGit = spawnSync('git', ['--version']).status === 0;

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'mock-coding-git-baseline-'));
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

/** Same isolation as the container: no global/system config, HOME elsewhere. */
const gitEnv = () => ({
  ...process.env,
  HOME: tmp,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
});
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, env: gitEnv() }).toString();

async function publicFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .sort();
}

describe.skipIf(!hasGit)('git baseline script', () => {
  it('commits exactly the public workspace, once, with the neutral identity', async () => {
    const problem = await writeSessionFixture(path.join(tmp, 'problems'), 'git-fixture');
    // A repo planted in the problem workspace must not be imported into the session.
    await mkdir(path.join(problem, 'workspace', '.git'));
    await writeFile(path.join(problem, 'workspace', '.git', 'HEAD'), `${CANARY}\n`);
    await mkdir(path.join(problem, 'workspace', 'pkg'));
    await writeFile(path.join(problem, 'workspace', 'pkg', '.git'), `gitdir: ${CANARY}\n`);
    const ws = path.join(tmp, 'session', 'workspace');
    await copyWorkspace(path.join(problem, 'workspace'), ws);
    const expected = await publicFiles(ws);
    expect(expected).not.toContain('.git/HEAD');
    expect(expected).not.toContain('pkg/.git');

    const res = spawnSync('sh', ['-c', GIT_BASELINE_SCRIPT], { cwd: ws, env: gitEnv() });
    expect(res.status, res.stderr.toString()).toBe(0);

    expect(git(ws, 'ls-tree', '-r', '--name-only', 'HEAD').trim().split('\n').sort()).toEqual(
      expected,
    );
    expect(git(ws, 'rev-list', '--all', '--count').trim()).toBe('1');
    expect(git(ws, 'log', '-1', '--format=%an <%ae>|%s').trim()).toBe(
      `${BASELINE_AUTHOR.name} <${BASELINE_AUTHOR.email}>|baseline`,
    );
    expect(git(ws, 'branch', '--show-current').trim()).toBe('main');
    expect(git(ws, 'status', '--porcelain')).toBe('');
    // No object anywhere in the repo carries hidden content.
    const objects = git(ws, 'cat-file', '--batch-all-objects', '--batch');
    expect(objects).not.toContain(CANARY);
    for (const hidden of ['notes.md', 'solution.patch', 'test_hidden.py', 'problem.yaml'])
      expect(objects).not.toContain(hidden);

    // Candidate can commit (identity in repo config); caches stay out of `git status`.
    await mkdir(path.join(ws, '__pycache__'));
    await writeFile(path.join(ws, '__pycache__', 'x.pyc'), 'x');
    expect(git(ws, 'status', '--porcelain')).toBe('');
    await writeFile(path.join(ws, 'src', 'calc.py'), 'def add(a, b):\n    return a + b\n');
    expect(git(ws, 'diff', '--name-only').trim()).toBe('src/calc.py');
    git(ws, 'commit', '-qam', 'fix');
    expect(git(ws, 'rev-list', '--count', 'HEAD').trim()).toBe('2');
  });

  it('refuses to run over an existing .git and leaves nothing behind on failure', async () => {
    const ws = path.join(tmp, 'ws');
    await mkdir(path.join(ws, '.git'), { recursive: true });
    const res = spawnSync('sh', ['-c', GIT_BASELINE_SCRIPT], { cwd: ws, env: gitEnv() });
    expect(res.status).not.toBe(0);

    const broken = path.join(tmp, 'broken');
    await mkdir(broken);
    await writeFile(path.join(broken, 'a.txt'), 'a');
    // An unusable identity makes `git commit` fail after `git init`.
    const script = GIT_BASELINE_SCRIPT.replace(`'${BASELINE_AUTHOR.email}'`, "''").replace(
      `'${BASELINE_AUTHOR.name}'`,
      "''",
    );
    const fail = spawnSync('sh', ['-c', script], {
      cwd: broken,
      env: { ...gitEnv(), GIT_AUTHOR_NAME: '', GIT_COMMITTER_NAME: '', EMAIL: '' },
    });
    expect(fail.status).not.toBe(0);
    expect(await readdir(broken)).toEqual(['a.txt']);
  });
});

describe('session start runs the baseline', () => {
  it('execs the script once in the new container; a failure does not fail the session', async () => {
    await writeSessionFixture(path.join(tmp, 'problems'), 'git-fixture');
    const backend = fakeBackend();
    const calls: string[][] = [];
    backend.execStream = async (_c, cmd, _env, onOutput) => {
      calls.push(cmd);
      onOutput('git is not installed in this image\n');
      return { done: Promise.resolve(127) };
    };
    const warnings: string[] = [];
    const manager = new SessionManager({
      dataDir: path.join(tmp, 'data'),
      problemRoots: [{ dir: path.join(tmp, 'problems'), source: 'seed' }],
      backend,
      log: { warn: (_o, msg) => warnings.push(String(msg)), info: () => undefined },
    });
    try {
      const info = await manager.create('git-fixture');
      expect(info.status).toBe('running');
      expect(calls).toEqual([['sh', '-c', GIT_BASELINE_SCRIPT]]);
      expect(warnings).toContain('git baseline failed');
    } finally {
      await manager.close();
    }
  });
});
