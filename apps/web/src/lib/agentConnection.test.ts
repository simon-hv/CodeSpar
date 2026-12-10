import type { AgentServerMessage } from '@mock-coding/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAgentConnection,
  HEARTBEAT_TIMEOUT_CODE,
  type ConnectionStatus,
  type SocketLike,
} from './agentConnection';

class FakeSocket implements SocketLike {
  readyState = 0;
  sent: unknown[] = [];
  closedWith: number | undefined;
  onopen: SocketLike['onopen'] = null;
  onmessage: SocketLike['onmessage'] = null;
  onclose: SocketLike['onclose'] = null;
  onerror: SocketLike['onerror'] = null;
  constructor(readonly url: string) {}
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close(code?: number) {
    this.closedWith = code ?? 1005;
    this.readyState = 3;
  }
  // test drivers
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  receive(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  drop(code = 1006, reason = '') {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

const ready = (over: Partial<Extract<AgentServerMessage, { type: 'ready' }>> = {}) => ({
  type: 'ready',
  provider: 'anthropic-api',
  model: 'claude-sonnet-5',
  mode: 'edit',
  maxMode: 'edit',
  autoAccept: { edits: false, commands: false },
  providerReady: true,
  busy: false,
  stream: 'stream-1',
  resumeFrom: 0,
  ...over,
});

function setup(opts: { graceMs?: number } = {}) {
  const sockets: FakeSocket[] = [];
  const messages: AgentServerMessage[] = [];
  const states: { connected: boolean; status: ConnectionStatus }[] = [];
  const conn = createAgentConnection({
    url: 'ws://host/ws/sessions/s1/agent',
    createSocket: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
    onMessage: (msg) => messages.push(msg),
    onState: (state) => states.push(state),
    pingIntervalMs: 20_000,
    deadAfterMs: 45_000,
    graceMs: opts.graceMs ?? 3000,
  });
  const last = () => sockets[sockets.length - 1]!;
  const status = () => states[states.length - 1]?.status;
  return { conn, sockets, messages, states, last, status };
}

describe('createAgentConnection', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends an app-level ping every interval and swallows pongs', () => {
    const t = setup();
    t.last().open();
    vi.advanceTimersByTime(20_000);
    expect(t.last().sent).toEqual([{ type: 'ping' }]);
    t.last().receive({ type: 'pong' });
    vi.advanceTimersByTime(20_000);
    expect(t.last().sent).toEqual([{ type: 'ping' }, { type: 'ping' }]);
    expect(t.messages).toEqual([]);
    t.conn.close();
  });

  it('replaces a silent (half-open) socket after deadAfterMs', () => {
    const t = setup();
    const first = t.last();
    first.open();
    // Pongs keep it alive…
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(20_000);
      first.receive({ type: 'pong' });
    }
    expect(t.sockets).toHaveLength(1);
    // …silence for > 45 s does not.
    vi.advanceTimersByTime(60_000);
    expect(first.closedWith).toBe(HEARTBEAT_TIMEOUT_CODE);
    vi.advanceTimersByTime(300);
    expect(t.sockets).toHaveLength(2);
    t.conn.close();
  });

  it('reconnects with stream + last seq and drops duplicates', () => {
    const t = setup();
    t.last().open();
    t.last().receive(ready({ resumeFrom: 3 }));
    t.last().receive({ type: 'text', delta: 'a', seq: 4 });
    t.last().receive({ type: 'text', delta: 'b', seq: 5 });
    t.last().drop(1006);
    vi.advanceTimersByTime(250);
    expect(t.sockets).toHaveLength(2);
    expect(t.last().url).toBe('ws://host/ws/sessions/s1/agent?stream=stream-1&since=5');

    t.last().open();
    t.last().receive(ready({ resumeFrom: 5, busy: true }));
    t.last().receive({ type: 'text', delta: 'b', seq: 5 }); // duplicate
    t.last().receive({ type: 'text', delta: 'c', seq: 6 });
    t.last().receive({ type: 'turn_end', stopReason: 'end_turn', ok: true, seq: 7 });
    const deltas = t.messages.flatMap((m) => (m.type === 'text' ? [m.delta] : []));
    expect(deltas).toEqual(['a', 'b', 'c']);
    expect(t.messages.filter((m) => m.type === 'ready')).toHaveLength(2);
    t.conn.close();
  });

  it('adopts the new stream after a server restart', () => {
    const t = setup();
    t.last().open();
    t.last().receive(ready({ stream: 'old', resumeFrom: 0 }));
    t.last().receive({ type: 'text', delta: 'a', seq: 9 });
    t.last().drop(1006);
    vi.advanceTimersByTime(250);
    t.last().open();
    t.last().receive(ready({ stream: 'new', resumeFrom: 0 }));
    t.last().receive({ type: 'text', delta: 'fresh', seq: 1 }); // seq restarted: not a duplicate
    expect(t.messages.flatMap((m) => (m.type === 'text' ? [m.delta] : []))).toEqual(['a', 'fresh']);
    t.conn.close();
  });

  it('shows the offline banner only when the outage outlasts the grace delay', () => {
    const t = setup({ graceMs: 3000 });
    t.last().open();
    expect(t.status()).toBe('online');

    // Quick blip: reconnected after 250 ms → never offline.
    t.last().drop(1006);
    vi.advanceTimersByTime(250);
    t.last().open();
    vi.advanceTimersByTime(5000);
    expect(t.states.some((s) => s.status === 'offline')).toBe(false);
    expect(t.states[t.states.length - 1]).toEqual({ connected: true, status: 'online' });

    // Real outage: every attempt fails → offline after 3 s, back online on success.
    t.last().drop(1006);
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(1000);
      if (t.last().readyState === 0) t.last().drop(1006);
    }
    vi.advanceTimersByTime(100);
    expect(t.status()).toBe('offline');
    vi.advanceTimersByTime(5000);
    t.last().open();
    expect(t.states[t.states.length - 1]).toEqual({ connected: true, status: 'online' });
    t.conn.close();
  });

  it('stops for good when the session is gone', () => {
    const t = setup();
    t.last().open();
    t.last().drop(4404, 'session not available');
    vi.advanceTimersByTime(60_000);
    expect(t.sockets).toHaveLength(1);
    expect(t.status()).toBe('closed');
    t.conn.close();
  });

  it('refuses to send while disconnected and resets backoff after a success', () => {
    const t = setup();
    expect(t.conn.send({ type: 'stop' })).toBe(false);
    t.last().open();
    expect(t.conn.send({ type: 'stop' })).toBe(true);
    // Several failures grow the delay…
    t.last().drop(1006);
    vi.advanceTimersByTime(250);
    t.last().drop(1006);
    vi.advanceTimersByTime(1000);
    t.last().drop(1006);
    vi.advanceTimersByTime(2000);
    expect(t.sockets).toHaveLength(4);
    // …and a successful open resets it to the fast first retry.
    t.last().open();
    t.last().drop(1006);
    vi.advanceTimersByTime(250);
    expect(t.sockets).toHaveLength(5);
    t.conn.close();
  });
});
