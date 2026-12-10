import { AgentServerMessage, type AgentClientMessage } from '@mock-coding/shared';

/**
 * Resilient client for `/ws/sessions/:id/agent` (SPEC §6, connection resilience). Framework-free
 * so the heartbeat/reconnect logic is unit-testable with a fake WebSocket and fake timers.
 *
 * - Heartbeat: sends `{type:'ping'}` every `pingIntervalMs`; if nothing at all arrives for
 *   `deadAfterMs`, the socket is considered dead and replaced (a half-open TCP connection
 *   never fires `close` on its own).
 * - Resume: remembers the server `stream` and the last `seq` seen, and reconnects with
 *   `?stream=…&since=…` so the server replays what was missed. Duplicate seqs are dropped.
 * - Banner: `onStatus` reports `offline` only once a disconnection has lasted `graceMs`, so a
 *   quick reconnect never flashes the warning.
 */

export const AGENT_PING_INTERVAL_MS = 20_000;
export const AGENT_DEAD_AFTER_MS = 45_000;
export const AGENT_BANNER_GRACE_MS = 3_000;

/** Close codes after which the client must not reconnect (session ended / sealed / unknown). */
const FINAL_CODES = new Set([1000, 4404, 4409]);
/** Close code the client uses when it gives up on a silent socket. */
export const HEARTBEAT_TIMEOUT_CODE = 4000;

export interface SocketLike {
  readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type ConnectionStatus =
  /** Socket open (or reconnecting within the grace delay). */
  | 'online'
  /** Disconnected for longer than the grace delay; reconnect attempts continue. */
  | 'offline'
  /** The server closed for good (session ended); no more attempts. */
  | 'closed';

export interface AgentConnectionOptions {
  /** Base URL (no query string): `ws(s)://host/ws/sessions/:id/agent`. */
  url: string;
  createSocket: (url: string) => SocketLike;
  onMessage: (msg: AgentServerMessage) => void;
  /** `connected` = socket open right now; `status` drives the banner. */
  onState: (state: { connected: boolean; status: ConnectionStatus }) => void;
  log?: (message: string) => void;
  pingIntervalMs?: number;
  deadAfterMs?: number;
  graceMs?: number;
  now?: () => number;
}

const OPEN = 1;

export interface AgentConnection {
  send(msg: AgentClientMessage): boolean;
  close(): void;
}

export function createAgentConnection(opts: AgentConnectionOptions): AgentConnection {
  const pingIntervalMs = opts.pingIntervalMs ?? AGENT_PING_INTERVAL_MS;
  const deadAfterMs = opts.deadAfterMs ?? AGENT_DEAD_AFTER_MS;
  const graceMs = opts.graceMs ?? AGENT_BANNER_GRACE_MS;
  const now = opts.now ?? (() => Date.now());
  const log = opts.log ?? (() => undefined);

  let ws: SocketLike | null = null;
  let stopped = false;
  let attempt = 0;
  let stream: string | null = null;
  let lastSeq = 0;
  let lastHeard = 0;
  let connected = false;
  let status: ConnectionStatus = 'online';
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  let pingTimer: ReturnType<typeof setInterval> | undefined;

  const report = () => opts.onState({ connected, status });
  const setStatus = (next: ConnectionStatus) => {
    if (status === next) return;
    status = next;
    report();
  };

  const urlFor = () =>
    stream === null
      ? opts.url
      : `${opts.url}?stream=${encodeURIComponent(stream)}&since=${lastSeq}`;

  const stopHeartbeat = () => {
    clearInterval(pingTimer);
    pingTimer = undefined;
  };

  const lost = (code: number, reason: string) => {
    stopHeartbeat();
    const wasConnected = connected;
    connected = false;
    ws = null;
    if (stopped) return;
    if (FINAL_CODES.has(code)) {
      log(`agent socket closed for good (code ${code}${reason ? `, ${reason}` : ''})`);
      clearTimeout(graceTimer);
      setStatus('closed');
      if (wasConnected) report();
      return;
    }
    log(`agent socket lost (code ${code}${reason ? `, ${reason}` : ''}); reconnecting`);
    if (wasConnected) report();
    if (graceTimer === undefined && status === 'online') {
      graceTimer = setTimeout(() => {
        graceTimer = undefined;
        if (!connected && !stopped) setStatus('offline');
      }, graceMs);
    }
    attempt += 1;
    // First retry is fast (a proxy idle-close is usually transient), then back off to 5 s.
    const delay = attempt === 1 ? 250 : Math.min(5000, 500 * 2 ** (attempt - 1));
    retryTimer = setTimeout(connect, delay);
  };

  function connect() {
    if (stopped) return;
    const socket = opts.createSocket(urlFor());
    ws = socket;
    socket.onopen = () => {
      if (ws !== socket) return;
      attempt = 0;
      connected = true;
      lastHeard = now();
      clearTimeout(graceTimer);
      graceTimer = undefined;
      status = 'online';
      report();
      pingTimer = setInterval(() => {
        if (ws !== socket) return;
        if (now() - lastHeard > deadAfterMs) {
          // Half-open connection: drop it without waiting for a close handshake.
          socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
          try {
            socket.close(HEARTBEAT_TIMEOUT_CODE, 'heartbeat timeout');
          } catch {
            // already closing
          }
          lost(HEARTBEAT_TIMEOUT_CODE, 'heartbeat timeout');
          return;
        }
        if (socket.readyState === OPEN) socket.send(JSON.stringify({ type: 'ping' }));
      }, pingIntervalMs);
    };
    socket.onmessage = (ev) => {
      if (ws !== socket) return;
      lastHeard = now();
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      const result = AgentServerMessage.safeParse(parsed);
      if (!result.success) return;
      const msg = result.data;
      if (msg.type === 'pong') return;
      if (msg.type === 'ready') {
        stream = msg.stream;
        lastSeq = msg.resumeFrom;
        opts.onMessage(msg);
        return;
      }
      if (msg.seq !== undefined) {
        if (msg.seq <= lastSeq) return; // already delivered before the reconnect
        lastSeq = msg.seq;
      }
      opts.onMessage(msg);
    };
    socket.onclose = (ev) => {
      if (ws !== socket) return;
      lost(ev.code, ev.reason);
    };
    socket.onerror = () => undefined;
  }

  connect();

  return {
    send(msg) {
      if (ws?.readyState === OPEN && connected) {
        ws.send(JSON.stringify(msg));
        return true;
      }
      return false;
    },
    close() {
      stopped = true;
      clearTimeout(retryTimer);
      clearTimeout(graceTimer);
      stopHeartbeat();
      if (ws) {
        const socket = ws;
        socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
        socket.close();
      }
      ws = null;
      connected = false;
    },
  };
}
