import { EventEmitter } from 'node:events';
import type { WebSocket, WebSocketServer } from 'ws';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startWsHeartbeat } from './wsHeartbeat.js';

class FakeSocket extends EventEmitter {
  pings = 0;
  terminated = false;
  answers = true;
  ping() {
    this.pings += 1;
    if (this.answers) queueMicrotask(() => this.emit('pong'));
  }
  terminate() {
    this.terminated = true;
  }
}

class FakeServer extends EventEmitter {
  clients = new Set<FakeSocket>();
  add(socket: FakeSocket) {
    this.clients.add(socket);
    this.emit('connection', socket);
  }
}

describe('startWsHeartbeat', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('pings every socket each interval and keeps the ones that answer', async () => {
    const wss = new FakeServer();
    const stop = startWsHeartbeat(wss as unknown as WebSocketServer, 25_000);
    const socket = new FakeSocket();
    wss.add(socket);

    for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(25_000);
    expect(socket.pings).toBe(4);
    expect(socket.terminated).toBe(false);
    stop();
    await vi.advanceTimersByTimeAsync(100_000);
    expect(socket.pings).toBe(4);
  });

  it('terminates a peer that missed a whole interval without a pong', async () => {
    const wss = new FakeServer();
    const stop = startWsHeartbeat(wss as unknown as WebSocketServer, 1000);
    const dead = new FakeSocket();
    dead.answers = false;
    const alive = new FakeSocket();
    wss.add(dead);
    wss.add(alive);

    await vi.advanceTimersByTimeAsync(1000); // first ping, no answer from `dead`
    expect(dead.terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(1000); // still silent → terminated
    expect(dead.terminated).toBe(true);
    expect(alive.terminated).toBe(false);
    stop();
  });

  it('is wired into the app: idle sockets get ping frames', async () => {
    vi.useRealTimers();
    const { buildApp } = await import('./app.js');
    const { mkdtemp, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const tmp = await mkdtemp(path.join(tmpdir(), 'mock-coding-hb-'));
    const app = await buildApp(
      {},
      { problemRoots: [], sessions: { dataDir: tmp }, wsHeartbeatMs: 50 },
    );
    let client: globalThis.WebSocket | undefined;
    try {
      await app.listen({ port: 0, host: '127.0.0.1' });
      const pings = await new Promise<number>((resolve, reject) => {
        let count = 0;
        app.websocketServer.once('connection', (ws: WebSocket) => {
          ws.on('pong', () => {
            count += 1;
            if (count === 2) resolve(count);
          });
        });
        const address = app.server.address();
        if (!address || typeof address === 'string') return reject(new Error('no address'));
        client = new globalThis.WebSocket(`ws://127.0.0.1:${address.port}/ws/ping`);
        setTimeout(() => reject(new Error('no pong within 2 s')), 2000);
      });
      // The browser-side peer (Node's WebSocket here) answers ping frames on its own.
      expect(pings).toBe(2);
    } finally {
      client?.close();
      await app.close();
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
