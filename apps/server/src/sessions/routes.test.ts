import { access, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  FileTreeResponse,
  RunStreamMessage,
  SessionResponse,
  type SessionEvent,
  type SessionWsMessage,
  type TerminalServerMessage,
} from '@mock-coding/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { readEvents } from './eventLog.js';
import { isAllowedOrigin } from './origin.js';
import { CANARY, fakeBackend, writeSessionFixture } from './testFixtures.js';

let tmp: string;
let app: Awaited<ReturnType<typeof buildApp>>;
let backend: ReturnType<typeof fakeBackend>;
let dataDir: string;

beforeAll(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'mock-coding-sessions-'));
  dataDir = path.join(tmp, 'data');
  await writeSessionFixture(path.join(tmp, 'problems'), 'fixture-py');
  backend = fakeBackend();
  app = await buildApp(
    {},
    {
      problemRoots: [{ dir: path.join(tmp, 'problems'), source: 'seed' }],
      sessions: { dataDir, backend },
      // The end-of-session debrief runs on End; use an instant fake coach so the sessions API
      // tests stay fast and independent of any configured model.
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
});

afterAll(async () => {
  await app.close();
  await rm(tmp, { recursive: true, force: true });
});

async function createSession(): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/sessions',
    payload: { problemId: 'fixture-py' },
  });
  expect(res.statusCode, res.body).toBe(201);
  expect(res.body).not.toContain(CANARY);
  return SessionResponse.parse(res.json()).session.id;
}

const sessionDir = (id: string) => path.join(dataDir, 'sessions', id);
const events = (id: string) => readEvents(sessionDir(id));
const waitFor = async <T>(fn: () => Promise<T | undefined>, ms = 3000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 50));
  }
};

describe('sessions API (fake container backend)', () => {
  it('creates a session from workspace/ only: no hidden files, no symlinks, no manifest', async () => {
    const id = await createSession();
    expect(backend.started).toContain(id);
    const files = await readdir(sessionDir(id));
    expect(files.sort()).toEqual(['events.jsonl', 'session.json', 'workspace']);
    const tree = FileTreeResponse.parse(
      (await app.inject({ method: 'GET', url: `/api/sessions/${id}/files` })).json(),
    );
    expect(tree.entries.map((e) => e.path)).toEqual([
      'src',
      'src/__init__.py',
      'src/calc.py',
      'src/main.py',
      'tests',
      'tests/__init__.py',
      'tests/test_calc.py',
    ]);
    await expect(access(path.join(sessionDir(id), 'workspace', 'notes-link.md'))).rejects.toThrow();
    const ev = await events(id);
    expect(ev[0]).toMatchObject({
      type: 'session_start',
      problemId: 'fixture-py',
      image: 'fake/fixture-py:test',
    });

    const info = await app.inject({ method: 'GET', url: `/api/sessions/${id}` });
    expect(info.body).not.toContain(CANARY);
    expect(info.body).not.toContain(dataDir);
    expect(info.body).not.toContain('fake-');
    const list = await app.inject({ method: 'GET', url: '/api/sessions' });
    expect(list.body).not.toContain(CANARY);
    expect(list.json().sessions.some((s: { id: string }) => s.id === id)).toBe(true);
  });

  it('rejects unknown problems and bad ids', async () => {
    expect(
      (await app.inject({ method: 'POST', url: '/api/sessions', payload: { problemId: 'nope' } }))
        .statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: 'POST', url: '/api/sessions', payload: { problemId: '../x' } }))
        .statusCode,
    ).toBe(400);
    for (const url of [
      '/api/sessions/nope',
      '/api/sessions/..%2F..%2Fetc',
      '/api/sessions/0123456789abcdef/files',
    ]) {
      expect((await app.inject({ method: 'GET', url })).statusCode, url).toBe(404);
    }
  });

  it('reads and writes files, logging saves with a diff', async () => {
    const id = await createSession();
    const read = await app.inject({
      method: 'GET',
      url: `/api/sessions/${id}/files/content?path=src/calc.py`,
    });
    expect(read.json()).toEqual({
      path: 'src/calc.py',
      content: 'def add(a, b):\n    return a - b\n',
    });
    const put = await app.inject({
      method: 'PUT',
      url: `/api/sessions/${id}/files/content`,
      payload: { path: 'src/calc.py', content: 'def add(a, b):\n    return a + b\n' },
    });
    expect(put.statusCode, put.body).toBe(200);
    expect(put.json()).toEqual({ path: 'src/calc.py', size: 32 });
    const saved = (await events(id)).find((e) => e.type === 'file_saved');
    expect(saved).toMatchObject({
      path: 'src/calc.py',
      source: 'editor',
      created: false,
      diffTruncated: false,
    });
    expect(saved && 'diff' in saved && saved.diff).toContain(
      '-    return a - b\n+    return a + b',
    );

    // Saving identical content logs nothing new.
    await app.inject({
      method: 'PUT',
      url: `/api/sessions/${id}/files/content`,
      payload: { path: 'src/calc.py', content: 'def add(a, b):\n    return a + b\n' },
    });
    expect((await events(id)).filter((e) => e.type === 'file_saved')).toHaveLength(1);
  });

  it('is path-traversal safe over HTTP (shape, encoding, symlinks planted by the container)', async () => {
    const id = await createSession();
    const ws = path.join(sessionDir(id), 'workspace');
    // What a candidate could do from the terminal: symlink out of the bind mount.
    await symlink('/etc', path.join(ws, 'etc-link'));
    await symlink('../../..', path.join(ws, 'up'));
    await writeFile(path.join(tmp, 'outside.txt'), 'outside');
    await symlink(path.join(tmp, 'outside.txt'), path.join(ws, 'out.txt'));

    const reads: [string, number][] = [
      ['../session.json', 400],
      ['..%2Fsession.json', 400],
      ['src%2F..%2F..%2Fsession.json', 400],
      ['%2Fetc%2Fpasswd', 400],
      ['src/%2E%2E/%2E%2E/session.json', 400],
      ['src%5C..%5C..%5Csession.json', 400],
      ['src%00.py', 400],
      ['', 400],
      ['etc-link/passwd', 403],
      ['up/data/sessions', 403],
      ['out.txt', 403],
      ['nope.py', 404],
    ];
    for (const [p, status] of reads) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/sessions/${id}/files/content?path=${p}`,
      });
      expect(res.statusCode, p).toBe(status);
      expect(res.body).not.toContain('root:');
      expect(res.body).not.toContain('outside');
    }
    const noPath = await app.inject({ method: 'GET', url: `/api/sessions/${id}/files/content` });
    expect(noPath.statusCode).toBe(400);

    const writes: [string, number][] = [
      ['../pwned.txt', 400],
      ['/tmp/pwned.txt', 400],
      ['up/pwned.txt', 403],
      ['out.txt', 403],
      ['etc-link/pwned', 403],
    ];
    for (const [p, status] of writes) {
      const res = await app.inject({
        method: 'PUT',
        url: `/api/sessions/${id}/files/content`,
        payload: { path: p, content: 'pwned' },
      });
      expect(res.statusCode, p).toBe(status);
    }
    expect(await readFile(path.join(tmp, 'outside.txt'), 'utf8')).toBe('outside');
    await expect(access(path.join(sessionDir(id), 'pwned.txt'))).rejects.toThrow();

    // Symlinks never show up in the tree.
    const tree = FileTreeResponse.parse(
      (await app.inject({ method: 'GET', url: `/api/sessions/${id}/files` })).json(),
    );
    expect(tree.entries.map((e) => e.path)).not.toContain('etc-link');
  });

  it('pushes watcher changes over the session WS and logs external changes', async () => {
    const id = await createSession();
    const messages: SessionWsMessage[] = [];
    const ws = await app.injectWS(
      `/ws/sessions/${id}`,
      {},
      {
        onInit: (w) => w.on('message', (d: Buffer) => messages.push(JSON.parse(d.toString()))),
      },
    );
    await waitFor(async () => (messages.some((m) => m.type === 'hello') ? true : undefined));
    expect(JSON.stringify(messages)).not.toContain(CANARY);

    await writeFile(path.join(sessionDir(id), 'workspace', 'src', 'new.py'), 'x = 1\n'); // "from the terminal"
    const created = await waitFor(async () =>
      messages.find((m) => m.type === 'file_changed' && m.path === 'src/new.py'),
    );
    expect(created).toEqual({
      type: 'file_changed',
      path: 'src/new.py',
      kind: 'created',
      isDir: false,
    });
    await waitFor(async () =>
      (await events(id)).find((e) => e.type === 'file_changed' && e.path === 'src/new.py'),
    );

    // A save through the API notifies the editor but is logged once (as file_saved).
    await app.inject({
      method: 'PUT',
      url: `/api/sessions/${id}/files/content`,
      payload: { path: 'src/calc.py', content: '# edited\n' },
    });
    await waitFor(async () =>
      messages.find((m) => m.type === 'file_changed' && m.path === 'src/calc.py'),
    );
    await new Promise((r) => setTimeout(r, 300));
    const ev = await events(id);
    expect(ev.filter((e) => e.type === 'file_changed' && e.path === 'src/calc.py')).toHaveLength(0);
    expect(ev.filter((e) => e.type === 'file_saved' && e.path === 'src/calc.py')).toHaveLength(1);

    // End: the socket is told and closed.
    const closed = new Promise<void>((r) => ws.on('close', () => r()));
    const end = await app.inject({ method: 'POST', url: `/api/sessions/${id}/end` });
    expect(end.json().session).toMatchObject({ status: 'ended', endReason: 'user' });
    await closed;
    expect(messages.at(-1)).toEqual({ type: 'session_ended', reason: 'user' });
  });

  it('streams Run/Test output as NDJSON and logs run events', async () => {
    const id = await createSession();
    const res = await app.inject({
      method: 'POST',
      url: `/api/sessions/${id}/run`,
      payload: { command: 'test' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/x-ndjson');
    const msgs = res.body
      .trim()
      .split('\n')
      .map((l) => RunStreamMessage.parse(JSON.parse(l)));
    expect(msgs[0]).toEqual({
      type: 'start',
      command: 'test',
      commandLine: 'python -m unittest discover -s tests -v',
    });
    expect(
      msgs
        .filter((m) => m.type === 'output')
        .map((m) => (m.type === 'output' ? m.data : ''))
        .join(''),
    ).toContain('done');
    expect(msgs.at(-1)).toMatchObject({
      type: 'exit',
      exitCode: 1,
      timedOut: false,
      cancelled: false,
    });
    const ev = await events(id);
    expect(ev.map((e) => e.type)).toEqual(expect.arrayContaining(['run_started', 'run_finished']));
    expect(ev.find((e) => e.type === 'run_finished')).toMatchObject({
      command: 'test',
      exitCode: 1,
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/sessions/${id}/run`,
          payload: { command: 'rm -rf /' },
        })
      ).statusCode,
    ).toBe(400);
  });

  it('bridges the terminal WS and logs command lines', async () => {
    const id = await createSession();
    const out: TerminalServerMessage[] = [];
    const ws = await app.injectWS(
      `/ws/sessions/${id}/terminal?cols=120&rows=30`,
      {},
      {
        onInit: (w) => w.on('message', (d: Buffer) => out.push(JSON.parse(d.toString()))),
      },
    );
    ws.send(JSON.stringify({ type: 'resize', cols: 100, rows: 40 }));
    ws.send(JSON.stringify({ type: 'input', data: 'ls\r' }));
    ws.send('not json');
    ws.send(JSON.stringify({ type: 'input', data: 'false\r' }));
    const ev = await waitFor(async () => {
      const cmds = (await events(id)).filter((e) => e.type === 'terminal_command');
      return cmds.length >= 2 ? cmds : undefined;
    });
    expect(
      ev.map((e: SessionEvent) => e.type === 'terminal_command' && [e.line, e.exitCode]),
    ).toEqual([
      ['ls', 0],
      ['false', 1],
    ]);
    const text = out.map((m) => (m.type === 'output' ? m.data : '')).join('');
    expect(text).toContain('ls output');
    expect(text).not.toContain('\x1b]6973');
    ws.terminate();
    await waitFor(async () =>
      (await events(id)).some((e) => e.type === 'terminal_close') ? true : undefined,
    );
  });

  it('rejects cross-site browser origins (HTTP and WebSocket upgrades)', async () => {
    const id = await createSession();
    const evil = { origin: 'https://evil.example' };
    const post = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: evil,
      payload: { problemId: 'fixture-py' },
    });
    expect(post.statusCode).toBe(403);
    await expect(app.injectWS(`/ws/sessions/${id}/terminal`, { headers: evil })).rejects.toThrow();
    const upgrade = await app.inject({
      method: 'GET',
      url: `/ws/sessions/${id}/terminal`,
      headers: {
        ...evil,
        connection: 'upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
      },
    });
    expect(upgrade.statusCode).toBe(403);
    for (const origin of ['http://localhost:31411', 'https://mock-coding.lab.simon-hv.dev']) {
      const ok = await app.inject({
        method: 'GET',
        url: `/api/sessions/${id}/files`,
        headers: { origin },
      });
      expect(ok.statusCode, origin).toBe(200);
    }
    expect(isAllowedOrigin('null')).toBe(false);
    expect(isAllowedOrigin('https://mock-coding.lab.simon-hv.dev.evil.example')).toBe(false);
    expect(isAllowedOrigin(undefined)).toBe(true);
  });

  it('accepts only UI events from the browser', async () => {
    const id = await createSession();
    const ok = await app.inject({
      method: 'POST',
      url: `/api/sessions/${id}/events`,
      payload: { type: 'brief_opened' },
    });
    expect(ok.statusCode).toBe(204);
    await app.inject({
      method: 'POST',
      url: `/api/sessions/${id}/events`,
      payload: { type: 'file_opened', path: 'src/calc.py' },
    });
    for (const payload of [
      { type: 'coach_hint_given', hint: 'forged' },
      { type: 'session_end', reason: 'user' },
      { type: 'brief_opened', extra: 1 },
      { type: 'nope' },
    ]) {
      expect(
        (await app.inject({ method: 'POST', url: `/api/sessions/${id}/events`, payload }))
          .statusCode,
      ).toBe(400);
    }
    const types = (await events(id)).map((e) => e.type);
    expect(types).toEqual(['session_start', 'brief_opened', 'file_opened']);
    expect((await events(id)).every((e) => typeof e.ts === 'string')).toBe(true);
  });

  it('ends idle sessions and refuses access afterwards', async () => {
    const id = await createSession();
    const ended = await app.sessions.sweepIdle(Date.now() + 24 * 3600_000);
    expect(ended).toContain(id);
    expect(backend.removed).toContain(`fake-${id}`);
    expect(
      (await app.inject({ method: 'GET', url: `/api/sessions/${id}` })).json().session,
    ).toMatchObject({
      status: 'ended',
      endReason: 'idle',
    });
    expect((await app.inject({ method: 'GET', url: `/api/sessions/${id}/files` })).statusCode).toBe(
      404,
    );
    expect((await events(id)).at(-1)).toMatchObject({ type: 'session_end', reason: 'idle' });
    expect(
      JSON.parse(await readFile(path.join(sessionDir(id), 'session.json'), 'utf8')).status,
    ).toBe('ended');
  });
});
