/**
 * Docker integration tests for the session runner. Opt in with `pnpm test:docker`
 * (DOCKER_TESTS=1); skipped when Docker is unreachable. Every container is removed in afterAll.
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  RunStreamMessage,
  SessionResponse,
  type SessionWsMessage,
  type TerminalServerMessage,
} from '@codespar/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { dockerAvailable } from '../problems/docker.js';
import { defaultProblemRoots } from '../problems/loader.js';
import {
  INSTANCE_LABEL,
  LEGACY_INSTANCE_LABEL,
  LEGACY_SESSION_LABEL,
  LIMITS,
  SCRATCH_TMPFS,
  SESSION_LABEL,
  containerName,
  execCapture,
  unsupportedLimits,
} from './container.js';
import { readEvents } from './eventLog.js';
import { SessionManager } from './manager.js';
import { CANARY, writeSessionFixture } from './testFixtures.js';

const enabled = process.env.DOCKER_TESTS === '1' && (await dockerAvailable());

const docker = (...args: string[]) => execFileSync('docker', args).toString().trim();
const containersOf = (instance: string) =>
  docker('ps', '-aq', '--filter', `label=${INSTANCE_LABEL}=${instance}`);

const waitFor = async <T>(
  fn: () => Promise<T | undefined> | T | undefined,
  ms = 15_000,
): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 100));
  }
};

describe.skipIf(!enabled)('session runner (docker)', () => {
  let tmp: string;
  let dataDir: string;
  let app: Awaited<ReturnType<typeof buildApp>>;
  const roots = () => [{ dir: path.join(tmp, 'problems'), source: 'seed' as const }];

  beforeAll(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'codespar-sessions-docker-'));
    dataDir = path.join(tmp, 'data');
    await writeSessionFixture(path.join(tmp, 'problems'), 'docker-fixture', {
      run: 'echo started; sleep 300',
    });
    app = await buildApp(
      {},
      {
        problemRoots: roots(),
        sessions: { dataDir },
        // The end-of-session debrief runs on End; use an instant fake coach so the runner
        // tests stay fast and never call a real model.
        coach: {
          createProvider: () => ({
            id: 'anthropic-api',
            async stream() {
              return 'not a debrief';
            },
          }),
          observer: { everyNEvents: 1e9, everyMMinutes: 1e9, pollIntervalMs: 1e9 },
        },
        debrief: { maxRepairs: 0, timeoutMs: 5_000, gradingTimeoutMs: 5_000 },
      },
    );
    await app.ready();
  }, 300_000);

  afterAll(async () => {
    const instance = app.sessions.instance;
    await app.close();
    expect(containersOf(instance)).toBe('');
    await rm(tmp, { recursive: true, force: true });
  }, 60_000);

  async function create(): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: { problemId: 'docker-fixture' },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.body).not.toContain(CANARY);
    return SessionResponse.parse(res.json()).session.id;
  }

  it('starts an isolated, limited, labelled container with only the workspace mounted', async () => {
    const id = await create();
    const info = JSON.parse(docker('inspect', containerName(id)))[0];
    expect(info.State.Running).toBe(true);
    expect(info.Config.Labels).toMatchObject({
      'codespar.dev': '1',
      [SESSION_LABEL]: id,
      [INSTANCE_LABEL]: app.sessions.instance,
    });
    expect(info.Config.User).not.toMatch(/^(0|root)(:|$)/);
    expect(info.HostConfig.NetworkMode).toBe('none');
    // Requested in every case; enforced only where the kernel has the memory cgroup (not on the
    // default Raspberry Pi OS cmdline, where Docker drops it and reports MemoryLimit=false).
    if ((await unsupportedLimits()).includes('memory')) expect(info.HostConfig.Memory).toBe(0);
    else expect(info.HostConfig.Memory).toBe(LIMITS.memoryBytes);
    expect(info.HostConfig.NanoCpus).toBeGreaterThan(0);
    expect(info.HostConfig.PidsLimit).toBeGreaterThan(0);
    expect(info.HostConfig.CapDrop).toEqual(['ALL']);
    expect(info.HostConfig.SecurityOpt).toContain('no-new-privileges');
    expect(info.HostConfig.ReadonlyRootfs).toBe(true);
    // Only in-memory scratch dirs are writable besides /workspace.
    expect(Object.keys(info.HostConfig.Tmpfs).sort()).toEqual(Object.keys(SCRATCH_TMPFS).sort());
    expect(info.HostConfig.Privileged).toBe(false);
    const mounts = info.Mounts.map((m: { Source: string; Destination: string }) => [
      m.Source,
      m.Destination,
    ]);
    expect(mounts).toEqual([[path.join(dataDir, 'sessions', id, 'workspace'), '/workspace']]);

    const cid = info.Id as string;
    const inside = await execCapture(cid, [
      'sh',
      '-c',
      'id -u; ls -A /workspace; cat /proc/net/dev | tail -n +3 | cut -d: -f1; touch /etc/x 2>&1 || true',
    ]);
    // No hidden data anywhere in the container filesystem.
    const grep = await execCapture(cid, [
      'sh',
      '-c',
      `grep -rl "${CANARY}" / --exclude-dir=proc --exclude-dir=sys --exclude-dir=dev 2>/dev/null; true`,
    ]);
    expect(grep.output.trim()).toBe('');
    const lines = inside.output.split('\n').map((l) => l.trim());
    expect(lines[0]).not.toBe('0');
    expect(lines).toContain('src');
    expect(lines).not.toContain('hidden');
    expect(lines).not.toContain('problem.yaml');
    expect(lines).not.toContain('notes-link.md');
    expect(lines.filter((l) => /^(eth|en|wl)/.test(l))).toEqual([]); // loopback only
    expect(inside.output).toMatch(/Read-only file system|Permission denied/);
  }, 300_000);

  it('workspace is a git repo with one baseline commit of the public files only', async () => {
    const id = await create();
    const cid = docker('inspect', '-f', '{{.Id}}', containerName(id));
    const sh = async (script: string) => {
      const r = await execCapture(cid, ['sh', '-c', script]);
      expect(r.exitCode, r.output).toBe(0);
      return r.output;
    };
    expect(await sh('git status --porcelain')).toBe('');
    expect((await sh('git rev-list --all --count')).trim()).toBe('1');
    expect((await sh('git log --format="%an <%ae>|%s"')).trim()).toBe(
      'CodeSpar <baseline@codespar.local>|baseline',
    );
    // Committed tree == the public workspace the candidate got (symlink skipped, no hidden/).
    expect((await sh('git ls-files')).trim().split('\n').sort()).toEqual([
      'src/__init__.py',
      'src/calc.py',
      'src/main.py',
      'tests/__init__.py',
      'tests/test_calc.py',
    ]);
    // No object in the repo (compressed on disk, so the filesystem grep can't see) is hidden data.
    expect(await sh('git cat-file --batch-all-objects --batch')).not.toContain(CANARY);

    const put = await app.inject({
      method: 'PUT',
      url: `/api/sessions/${id}/files/content`,
      payload: { path: 'src/calc.py', content: 'def add(a, b):\n    return a + b\n' },
    });
    expect(put.statusCode).toBe(200);
    expect((await sh('git status --porcelain')).trim()).toBe('M src/calc.py');
    const diff = await sh('git diff');
    expect(diff).toContain('-    return a - b');
    expect(diff).toContain('+    return a + b');
    // git stash works (read-only rootfs, HOME=/tmp, host uid) and restores the edit.
    await sh('git stash -q && git diff --quiet && git stash pop -q');
    expect((await sh('git status --porcelain')).trim()).toBe('M src/calc.py');
    // Caches produced by a test run stay out of `git status`.
    await sh('mkdir -p .pytest_cache __pycache__ && touch .pytest_cache/x __pycache__/y.pyc');
    expect((await sh('git status --porcelain')).trim()).toBe('M src/calc.py');

    // .git is invisible to the tree and search, and unreachable through the file API.
    const tree = await app.inject({ method: 'GET', url: `/api/sessions/${id}/files` });
    expect(tree.statusCode).toBe(200);
    expect(tree.body).not.toContain('.git');
    const search = await app.inject({
      method: 'GET',
      url: `/api/sessions/${id}/search?q=baseline`,
    });
    expect(search.statusCode).toBe(200);
    expect(search.json().files ?? search.json()).not.toContainEqual(
      expect.objectContaining({ path: expect.stringContaining('.git') }),
    );
    expect(search.body).not.toContain('.git/');
    for (const p of ['.git/config', '.git/HEAD', '.git/info/exclude']) {
      const get = await app.inject({
        method: 'GET',
        url: `/api/sessions/${id}/files/content?path=${encodeURIComponent(p)}`,
      });
      expect(get.statusCode).toBe(403);
      const write = await app.inject({
        method: 'PUT',
        url: `/api/sessions/${id}/files/content`,
        payload: { path: p, content: 'pwned' },
      });
      expect(write.statusCode).toBe(403);
    }
    expect(await sh('git config user.email')).toContain('baseline@codespar.local');
  }, 300_000);

  it('streams Test runs and sees host-side edits (bind mount)', async () => {
    const id = await create();
    const runTest = async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/api/sessions/${id}/run`,
        payload: { command: 'test' },
      });
      return res.body
        .trim()
        .split('\n')
        .map((l) => RunStreamMessage.parse(JSON.parse(l)));
    };
    const first = await runTest();
    expect(first.at(-1)).toMatchObject({
      type: 'exit',
      exitCode: 1,
      cancelled: false,
      timedOut: false,
    });
    expect(first.map((m) => (m.type === 'output' ? m.data : '')).join('')).toContain('FAILED');

    const put = await app.inject({
      method: 'PUT',
      url: `/api/sessions/${id}/files/content`,
      payload: { path: 'src/calc.py', content: 'def add(a, b):\n    return a + b\n' },
    });
    expect(put.statusCode).toBe(200);
    const second = await runTest();
    expect(second.at(-1)).toMatchObject({ type: 'exit', exitCode: 0 });

    const ev = await readEvents(path.join(dataDir, 'sessions', id));
    const finished = ev.filter((e) => e.type === 'run_finished');
    expect(finished.map((e) => e.type === 'run_finished' && e.exitCode)).toEqual([1, 0]);
    expect(ev.some((e) => e.type === 'file_saved' && e.path === 'src/calc.py')).toBe(true);
  }, 300_000);

  it('cancels a long Run (whole process group) when the client goes away', async () => {
    const id = await create();
    const abort = new AbortController();
    const msgs: RunStreamMessage[] = [];
    const started = Date.now();
    const done = app.sessions.run(id, 'run', (m) => msgs.push(m), abort.signal);
    await waitFor(() =>
      msgs.some((m) => m.type === 'output' && m.data.includes('started')) ? true : undefined,
    );
    abort.abort();
    await done;
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(msgs.at(-1)).toMatchObject({ type: 'exit', cancelled: true });
    const cid = docker('inspect', '-f', '{{.Id}}', containerName(id));
    const ps = await execCapture(cid, [
      'sh',
      '-c',
      'cat /proc/[0-9]*/cmdline 2>/dev/null | tr "\\0" " "',
    ]);
    expect(ps.output).not.toContain('sleep 300');
  }, 120_000);

  it('bridges an interactive TTY over the terminal WS, logs commands, and the watcher sees changes', async () => {
    const id = await create();
    const sessionMsgs: SessionWsMessage[] = [];
    const sws = await app.injectWS(
      `/ws/sessions/${id}`,
      {},
      {
        onInit: (w) => w.on('message', (d: Buffer) => sessionMsgs.push(JSON.parse(d.toString()))),
      },
    );
    const out: TerminalServerMessage[] = [];
    const tws = await app.injectWS(
      `/ws/sessions/${id}/terminal?cols=100&rows=30`,
      {},
      {
        onInit: (w) => w.on('message', (d: Buffer) => out.push(JSON.parse(d.toString()))),
      },
    );
    const text = () => out.map((m) => (m.type === 'output' ? m.data : '')).join('');
    await waitFor(() => (text().includes('$ ') ? true : undefined));
    tws.send(JSON.stringify({ type: 'resize', cols: 132, rows: 40 }));
    tws.send(JSON.stringify({ type: 'input', data: 'stty size\r' }));
    await waitFor(() => (text().includes('40 132') ? true : undefined));
    tws.send(JSON.stringify({ type: 'input', data: 'echo made > made.txt\r' }));
    tws.send(JSON.stringify({ type: 'input', data: 'cat nope.txt\r' }));

    const cmds = await waitFor(async () => {
      const ev = (await readEvents(path.join(dataDir, 'sessions', id))).filter(
        (e) => e.type === 'terminal_command',
      );
      return ev.length >= 3 ? ev : undefined;
    });
    expect(cmds.map((e) => e.type === 'terminal_command' && [e.line, e.exitCode])).toEqual([
      ['stty size', 0],
      ['echo made > made.txt', 0],
      ['cat nope.txt', 1],
    ]);
    const catCmd = cmds[2];
    expect(catCmd?.type === 'terminal_command' && catCmd.outputTail).toContain('No such file');
    expect(text()).not.toContain('6973;');

    const change = await waitFor(() =>
      sessionMsgs.find((m) => m.type === 'file_changed' && m.path === 'made.txt'),
    );
    expect(change).toMatchObject({ kind: 'created', isDir: false });
    const file = await app.inject({
      method: 'GET',
      url: `/api/sessions/${id}/files/content?path=made.txt`,
    });
    expect(file.json().content).toBe('made\n');

    // A symlink made inside the container cannot be followed by the host-side file API.
    tws.send(JSON.stringify({ type: 'input', data: 'ln -s /etc/hostname host-link\r' }));
    await waitFor(() =>
      sessionMsgs.some((m) => m.type === 'file_changed' && m.path === 'host-link')
        ? true
        : undefined,
    ).catch(() => undefined);
    const link = await app.inject({
      method: 'GET',
      url: `/api/sessions/${id}/files/content?path=host-link`,
    });
    expect([403, 404]).toContain(link.statusCode);

    tws.send(JSON.stringify({ type: 'input', data: 'exit\r' }));
    await waitFor(() => out.find((m) => m.type === 'exit'));
    sws.terminate();
  }, 120_000);

  it('End removes the container and keeps the workspace + log', async () => {
    const id = await create();
    const res = await app.inject({ method: 'POST', url: `/api/sessions/${id}/end` });
    expect(res.json().session).toMatchObject({ status: 'ended', endReason: 'user' });
    expect(docker('ps', '-aq', '--filter', `label=${SESSION_LABEL}=${id}`)).toBe('');
    const ev = await readEvents(path.join(dataDir, 'sessions', id));
    expect(ev.at(-1)).toMatchObject({ type: 'session_end', reason: 'user' });
    // Second End is idempotent.
    expect((await app.inject({ method: 'POST', url: `/api/sessions/${id}/end` })).statusCode).toBe(
      200,
    );
  }, 300_000);

  it('reaps orphans of its own data dir only', async () => {
    // A session started by "a previous server process" on another data dir...
    const otherData = path.join(tmp, 'other-data');
    const other = new SessionManager({ dataDir: otherData, problemRoots: roots() });
    const otherInfo = await other.create('docker-fixture');
    // ...and one on ours, whose server then "crashes" (no end()).
    const crashed = new SessionManager({ dataDir, problemRoots: roots() });
    const crashedInfo = await crashed.create('docker-fixture');

    const fresh = new SessionManager({ dataDir, problemRoots: roots() });
    const reaped = await fresh.reapOrphans();
    expect(reaped.containers).toBeGreaterThanOrEqual(1);
    expect(docker('ps', '-aq', '--filter', `label=${SESSION_LABEL}=${crashedInfo.id}`)).toBe('');
    expect(docker('ps', '-aq', '--filter', `label=${SESSION_LABEL}=${otherInfo.id}`)).not.toBe('');
    expect((await fresh.info(crashedInfo.id)).status).toBe('ended');
    const ev = await readEvents(path.join(dataDir, 'sessions', crashedInfo.id));
    expect(ev.at(-1)).toMatchObject({ type: 'session_end', reason: 'server_restart' });

    await other.close();
    expect(containersOf(other.instance)).toBe('');
    await fresh.close();
    await crashed.close(); // container already gone: must not throw
  }, 300_000);

  it('also reaps containers labelled before the CodeSpar rename (mock-coding.*)', async () => {
    const fresh = new SessionManager({ dataDir, problemRoots: roots() });
    const legacy = (instance: string, sessionId: string) =>
      docker(
        'run',
        '-d',
        '--label',
        `${LEGACY_SESSION_LABEL}=${sessionId}`,
        '--label',
        `${LEGACY_INSTANCE_LABEL}=${instance}`,
        '--label',
        'codespar.dev=1',
        '--network',
        'none',
        'alpine:latest',
        'sleep',
        '300',
      );
    const ours = legacy(fresh.instance, 'legacy-ours');
    const theirs = legacy('someone-else', 'legacy-theirs');
    try {
      const reaped = await fresh.reapOrphans();
      expect(reaped.containers).toBeGreaterThanOrEqual(1);
      expect(docker('ps', '-aq', '--no-trunc', '--filter', `id=${ours}`)).toBe('');
      expect(docker('ps', '-aq', '--no-trunc', '--filter', `id=${theirs}`)).not.toBe('');
    } finally {
      // `ours` is normally gone already: ignore "No such container".
      execFileSync('docker', ['rm', '-f', ours, theirs], { stdio: 'ignore' });
      await fresh.close();
    }
  }, 300_000);
});

/**
 * Regression: every seed's Test and Run commands must actually start inside the hardened session
 * container (read-only rootfs, non-root). The TS seed once died at vitest startup because vite
 * could not write `/node_modules/.vite-temp`.
 */
describe.skipIf(!enabled)('seed problems run in session containers (docker)', () => {
  let tmp: string;
  let manager: SessionManager;

  beforeAll(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'codespar-seeds-docker-'));
    manager = new SessionManager({
      dataDir: path.join(tmp, 'data'),
      problemRoots: defaultProblemRoots().filter((r) => r.source === 'seed'),
    });
  });

  afterAll(async () => {
    const instance = manager.instance;
    await manager.close();
    expect(containersOf(instance)).toBe('');
    await rm(tmp, { recursive: true, force: true });
  }, 60_000);

  // Signature of a suite that actually ran (summary line), per test runner.
  const SEEDS = [
    { id: 'expense-claims-py', suiteRan: /\d+ (passed|failed)/ },
    { id: 'subscription-billing-ts', suiteRan: /Tests\s+.*\d+ (passed|failed)/ },
  ];

  for (const seed of SEEDS) {
    it(`${seed.id}: test runs the suite and run starts the program`, async () => {
      const info = await manager.create(seed.id);
      const exec = async (command: 'test' | 'run', ms: number) => {
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), ms); // long-running programs (servers)
        const msgs: RunStreamMessage[] = [];
        await manager.run(info.id, command, (m) => msgs.push(m), abort.signal);
        clearTimeout(timer);
        const output = msgs.map((m) => (m.type === 'output' ? m.data : '')).join('');
        return { output, exit: msgs.at(-1) };
      };

      const test = await exec('test', 120_000);
      expect(test.output).not.toMatch(/EROFS|EACCES|ENOENT|Read-only file system/);
      expect(test.output).toMatch(seed.suiteRan);
      expect(test.exit).toMatchObject({ type: 'exit', cancelled: false, timedOut: false });

      const run = await exec('run', 8_000);
      expect(run.output).not.toMatch(/EROFS|EACCES|ENOENT|Read-only file system|Traceback/);
      expect(run.output.trim().length).toBeGreaterThan(0);
      // Either the program exited cleanly or it was still serving when we stopped it.
      const exit = run.exit as Extract<RunStreamMessage, { type: 'exit' }>;
      expect(exit.cancelled || exit.exitCode === 0).toBe(true);

      await manager.end(info.id, 'user');
    }, 300_000);
  }
});
