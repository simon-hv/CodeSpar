import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AgentServerMessage,
  type AgentClientMessage,
  type AgentServerMessage as ClientMessage,
} from '@mock-coding/shared';
import { buildApp } from '../app.js';
import { readEvents } from '../sessions/eventLog.js';
import { CANARY, fakeBackend, writeSessionFixture } from '../sessions/testFixtures.js';
import { saveSettings } from '../settings.js';
import { executeTool } from '../agent/tools.js';
import type { AgentProvider, AgentTurnInput, AgentTurnResult } from '../agent/provider.js';

let tmp: string;
let dataDir: string;
let problemsDir: string;
let app: FastifyInstance;
let port: number;
let behavior: (input: AgentTurnInput) => Promise<void>;
let captured: AgentTurnInput[];
/** A turn survives this long without a socket (short so the expiry test stays fast). */
const GRACE_MS = 1500;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A turn that emits `first`, waits for `release()` (or abort), then emits `second`. */
function gatedBehavior() {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const state = { aborted: false };
  const run = async (input: AgentTurnInput) => {
    input.host.emit({ type: 'text', delta: 'first ' });
    await Promise.race([
      gate,
      new Promise<void>((resolve) =>
        input.signal.addEventListener('abort', () => {
          state.aborted = true;
          resolve();
        }),
      ),
    ]);
    if (input.signal.aborted) throw new Error('aborted');
    input.host.emit({ type: 'text', delta: 'second' });
  };
  return { run, release: () => release(), state };
}

function proposeBehavior(newContent: string) {
  return async (input: AgentTurnInput) => {
    input.host.emit({ type: 'text', delta: 'Looking at the file.\n' });
    const result = await executeTool(input.host, 'propose_edit', {
      path: 'src/main.py',
      content: newContent,
    });
    input.host.emit({ type: 'text', delta: ` ${result.text}\n` });
  };
}

function scriptedProvider(): AgentProvider {
  return {
    id: 'anthropic-api',
    async streamTurn(input: AgentTurnInput): Promise<AgentTurnResult> {
      captured.push(input);
      await behavior(input);
      return { text: 'turn finished', stopReason: 'end_turn' };
    },
  };
}

interface Connection {
  messages: ClientMessage[];
  send: (message: AgentClientMessage) => void;
  close: () => void;
}

function connect(sessionId: string, query = ''): Promise<Connection> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/sessions/${sessionId}/agent${query}`);
    const messages: ClientMessage[] = [];
    const timer = setTimeout(() => reject(new Error('WebSocket connect timeout')), 3000);
    ws.onopen = () => {
      clearTimeout(timer);
      resolve({
        messages,
        send: (message) => ws.send(JSON.stringify(message)),
        close: () => ws.close(),
      });
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error('WebSocket error'));
    };
    ws.onmessage = (event) => {
      const parsed = AgentServerMessage.safeParse(JSON.parse(String(event.data)));
      if (parsed.success) messages.push(parsed.data);
    };
  });
}

async function waitFor(
  messages: ClientMessage[],
  predicate: (message: ClientMessage) => boolean,
  timeout = 8000,
): Promise<ClientMessage> {
  const end = Date.now() + timeout;
  for (;;) {
    const found = messages.find(predicate);
    if (found) return found;
    if (Date.now() > end) throw new Error('timed out waiting for a message');
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function createSession(problemId: string): Promise<{ id: string; dir: string }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/sessions',
    payload: { problemId },
  });
  expect(res.statusCode).toBe(201);
  const session = JSON.parse(res.body).session as { id: string };
  return { id: session.id, dir: path.join(dataDir, 'sessions', session.id) };
}

beforeAll(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'mock-coding-agent-ws-'));
  dataDir = path.join(tmp, 'data');
  problemsDir = path.join(tmp, 'problems');
  await writeSessionFixture(problemsDir, 'fixture-py');
  await writeSessionFixture(problemsDir, 'fixture-chat');
  // The chat fixture is created with the default edit manifest; switch its mode.
  const chatProblem = path.join(problemsDir, 'fixture-chat', 'problem.yaml');
  const chatManifest = await readFile(chatProblem, 'utf8');
  await writeFile(chatProblem, chatManifest.replace('runtime:', 'agent:\n  mode: chat\nruntime:'));
  await saveSettings(dataDir, {
    provider: 'anthropic-api',
    model: 'claude-sonnet-5',
    anthropicApiKey: 'sk-ant-test',
  });
  app = await buildApp(
    {},
    {
      problemRoots: [{ dir: problemsDir, source: 'seed' }],
      sessions: { dataDir, backend: fakeBackend() },
      agent: { createProvider: () => scriptedProvider(), detachGraceMs: GRACE_MS },
    },
  );
  behavior = async () => undefined;
  captured = [];
  await app.listen({ port: 0, host: '127.0.0.1' });
  port = (app.server.address() as AddressInfo).port;
});

afterAll(async () => {
  await app.close();
  await rm(tmp, { recursive: true, force: true });
});

describe('agent panel over WebSocket', () => {
  it('runs a turn with a diff proposal, applies it on approval and logs everything', async () => {
    const { id, dir } = await createSession('fixture-py');
    const conn = await connect(id);
    behavior = proposeBehavior('print("changed by agent")\n');
    captured = [];
    try {
      const ready = await waitFor(conn.messages, (m) => m.type === 'ready');
      expect(ready.type === 'ready' && ready.provider).toBe('anthropic-api');
      expect(ready.type === 'ready' && ready.mode).toBe('edit');
      expect(ready.type === 'ready' && ready.providerReady).toBe(true);

      conn.send({
        type: 'prompt',
        text: 'Add a print statement',
        openFile: { path: 'src/main.py', content: 'print("hello from run")\n' },
      });

      const proposal = await waitFor(conn.messages, (m) => m.type === 'proposal');
      if (proposal.type !== 'proposal') throw new Error('expected a diff proposal');
      expect(proposal.kind).toBe('diff');
      expect(proposal.path).toBe('src/main.py');
      expect(proposal.newContent).toContain('changed by agent');
      expect(proposal.diff).toContain('-print("hello from run")');

      conn.send({ type: 'approval', proposalId: proposal.proposalId, decision: 'approved' });

      await waitFor(conn.messages, (m) => m.type === 'turn_end');

      expect(captured).toHaveLength(1);
      const turn = captured[0]!;
      expect(turn.system).not.toContain(CANARY);
      expect(turn.prompt).not.toContain(CANARY);
      // The public brief + the open file are in context; hidden data is not.
      expect(turn.prompt).toContain('print("hello from run")');
      expect(turn.prompt).toContain('Add a print statement');

      const raw = await readFile(path.join(dir, 'events.jsonl'), 'utf8');
      expect(raw).not.toContain(CANARY);
      const events = await readEvents(dir);
      expect(events.map((e) => e.type)).toEqual(
        expect.arrayContaining([
          'agent_prompt',
          'agent_response',
          'diff_proposed',
          'diff_decided',
          'file_saved',
          'agent_tool_call',
        ]),
      );
      const decided = events.find(
        (e) => e.type === 'diff_decided' && e.proposalId === proposal.proposalId,
      );
      expect(decided?.type === 'diff_decided' && decided.decision).toBe('accepted');
      expect(decided?.type === 'diff_decided' && decided.decisionMs).toBeGreaterThanOrEqual(0);
      const saved = events.find(
        (e) => e.type === 'file_saved' && e.path === 'src/main.py' && e.source === 'agent',
      );
      expect(saved).toBeTruthy();
      expect(await readFile(path.join(dir, 'workspace', 'src', 'main.py'), 'utf8')).toContain(
        'changed by agent',
      );
    } finally {
      conn.close();
    }
  });

  it('applies nothing when the candidate is rejected', async () => {
    const { id, dir } = await createSession('fixture-py');
    const conn = await connect(id);
    behavior = proposeBehavior('print("changed by agent")\n');
    captured = [];
    try {
      await waitFor(conn.messages, (m) => m.type === 'ready');
      conn.send({ type: 'prompt', text: 'Rewrite main.py' });

      const proposal = await waitFor(conn.messages, (m) => m.type === 'proposal');
      if (proposal.type !== 'proposal') throw new Error('expected a diff proposal');
      expect(proposal.kind).toBe('diff');
      conn.send({ type: 'approval', proposalId: proposal.proposalId, decision: 'rejected' });
      await waitFor(conn.messages, (m) => m.type === 'turn_end');

      expect(captured).toHaveLength(1);
      expect(captured[0]!.prompt).not.toContain(CANARY);
      const events = await readEvents(dir);
      const decided = events.find(
        (e) => e.type === 'diff_decided' && e.proposalId === proposal.proposalId,
      );
      expect(decided?.type === 'diff_decided' && decided.decision).toBe('rejected');
      expect(events.some((e) => e.type === 'file_saved' && e.path === 'src/main.py')).toBe(false);
      expect(await readFile(path.join(dir, 'workspace', 'src', 'main.py'), 'utf8')).toBe(
        'print("hello from run")\n',
      );
    } finally {
      conn.close();
    }
  });

  it('is chat-only in chat mode: no diff proposal is emitted', async () => {
    const { id, dir } = await createSession('fixture-chat');
    const conn = await connect(id);
    behavior = async (input) => {
      input.host.emit({ type: 'text', delta: 'Hello from chat\n' });
    };
    captured = [];
    try {
      const ready = await waitFor(conn.messages, (m) => m.type === 'ready');
      expect(ready.type === 'ready' && ready.mode).toBe('chat');
      conn.send({
        type: 'prompt',
        text: 'Hello',
        openFile: { path: 'src/main.py', content: 'print("hi")\n' },
      });
      await waitFor(conn.messages, (m) => m.type === 'turn_end');

      expect(captured).toHaveLength(1);
      expect(captured[0]!.prompt).not.toContain(CANARY);
      expect(conn.messages.some((m) => m.type === 'proposal')).toBe(false);
      const events = await readEvents(dir);
      expect(events.map((e) => e.type)).toEqual(
        expect.arrayContaining(['agent_prompt', 'agent_response']),
      );
      expect(events.some((e) => e.type === 'diff_proposed')).toBe(false);
    } finally {
      conn.close();
    }
  });
});

describe('agent socket resilience (heartbeat + resume)', () => {
  const texts = (messages: ClientMessage[]) =>
    messages.flatMap((m) => (m.type === 'text' ? [m.delta] : []));

  it('answers an app-level ping with pong', async () => {
    const { id } = await createSession('fixture-py');
    const conn = await connect(id);
    try {
      await waitFor(conn.messages, (m) => m.type === 'ready');
      conn.send({ type: 'ping' });
      await waitFor(conn.messages, (m) => m.type === 'pong');
    } finally {
      conn.close();
    }
  });

  it('keeps the turn running across a reconnect and replays only the missed messages', async () => {
    const { id } = await createSession('fixture-py');
    const gated = gatedBehavior();
    behavior = gated.run;
    const first = await connect(id);
    const ready = await waitFor(first.messages, (m) => m.type === 'ready');
    if (ready.type !== 'ready') throw new Error('expected ready');
    expect(ready.busy).toBe(false);
    first.send({ type: 'prompt', text: 'Explain the code' });
    const seen = await waitFor(first.messages, (m) => m.type === 'text');
    expect(seen.type === 'text' && seen.seq).toBeGreaterThan(0);
    first.close(); // e.g. the proxy dropped the idle socket

    await sleep(100);
    gated.release(); // the turn finishes while nobody is connected
    await sleep(100);

    const since = seen.type === 'text' ? seen.seq : 0;
    const second = await connect(id, `?stream=${ready.stream}&since=${since}`);
    try {
      const again = await waitFor(second.messages, (m) => m.type === 'ready');
      expect(again.type === 'ready' && again.stream).toBe(ready.stream);
      expect(again.type === 'ready' && again.resumeFrom).toBe(since);
      expect(again.type === 'ready' && again.gap).toBeUndefined();
      const end = await waitFor(second.messages, (m) => m.type === 'turn_end');
      expect(end.type === 'turn_end' && end.ok).toBe(true);
      expect(gated.state.aborted).toBe(false);
      // `first ` was already delivered: only `second` is replayed, in order, before turn_end.
      expect(texts(second.messages)).toEqual(['second']);
      const types = second.messages.map((m) => m.type);
      expect(types.indexOf('text')).toBeLessThan(types.indexOf('turn_end'));
    } finally {
      second.close();
    }
  });

  it('gives a fresh client mid-turn busy=true and the running turn so far', async () => {
    const { id } = await createSession('fixture-py');
    const gated = gatedBehavior();
    behavior = gated.run;
    const first = await connect(id);
    await waitFor(first.messages, (m) => m.type === 'ready');
    first.send({ type: 'prompt', text: 'Explain the code' });
    await waitFor(first.messages, (m) => m.type === 'text');

    const reload = await connect(id); // e.g. a page reload: no stream/since
    try {
      const ready = await waitFor(reload.messages, (m) => m.type === 'ready');
      expect(ready.type === 'ready' && ready.busy).toBe(true);
      await waitFor(reload.messages, (m) => m.type === 'text');
      expect(texts(reload.messages)).toEqual(['first ']);
      gated.release();
      await waitFor(reload.messages, (m) => m.type === 'turn_end');
      await waitFor(first.messages, (m) => m.type === 'turn_end');
      expect(texts(reload.messages)).toEqual(['first ', 'second']);
    } finally {
      first.close();
      reload.close();
    }
  });

  it('stops the turn once nobody reconnected within the grace period', async () => {
    const { id } = await createSession('fixture-py');
    const gated = gatedBehavior();
    behavior = gated.run;
    const first = await connect(id);
    const ready = await waitFor(first.messages, (m) => m.type === 'ready');
    if (ready.type !== 'ready') throw new Error('expected ready');
    first.send({ type: 'prompt', text: 'Explain the code' });
    const seen = await waitFor(first.messages, (m) => m.type === 'text');
    first.close();

    await sleep(GRACE_MS / 2);
    expect(gated.state.aborted).toBe(false);
    await sleep(GRACE_MS);
    expect(gated.state.aborted).toBe(true);

    const since = seen.type === 'text' ? seen.seq : 0;
    const second = await connect(id, `?stream=${ready.stream}&since=${since}`);
    try {
      const again = await waitFor(second.messages, (m) => m.type === 'ready');
      expect(again.type === 'ready' && again.busy).toBe(false);
      const end = await waitFor(second.messages, (m) => m.type === 'turn_end');
      expect(end.type === 'turn_end' && end.stopReason).toBe('aborted');
    } finally {
      second.close();
    }
  });

  it('treats an unknown stream (server restarted) as a fresh client', async () => {
    const { id } = await createSession('fixture-py');
    const conn = await connect(id, '?stream=old-server&since=42');
    try {
      const ready = await waitFor(conn.messages, (m) => m.type === 'ready');
      expect(ready.type === 'ready' && ready.stream).not.toBe('old-server');
      expect(ready.type === 'ready' && ready.busy).toBe(false);
      expect(ready.type === 'ready' && ready.resumeFrom).toBe(0);
    } finally {
      conn.close();
    }
  });
});
