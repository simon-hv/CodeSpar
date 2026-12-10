import type { WebSocket, WebSocketServer } from 'ws';

/** Below every proxy idle timeout on the path (NPM/nginx: 90 s, many defaults: 60 s). */
export const WS_HEARTBEAT_MS = 25_000;

/**
 * Protocol-level keepalive for every WebSocket the app serves (agent, terminal, session
 * events): a ping frame every `intervalMs` keeps idle proxies from closing the connection
 * (nginx counts any upstream frame as activity), and a peer that missed a whole interval
 * without answering pong is terminated so its resources (shell, agent listener) are freed.
 * Browsers answer pings automatically; no client code is needed.
 */
export function startWsHeartbeat(
  wss: WebSocketServer,
  intervalMs: number = WS_HEARTBEAT_MS,
): () => void {
  const alive = new WeakMap<WebSocket, boolean>();
  const onConnection = (ws: WebSocket) => {
    alive.set(ws, true);
    ws.on('pong', () => alive.set(ws, true));
  };
  wss.on('connection', onConnection);
  const timer = setInterval(() => {
    for (const ws of wss.clients) {
      if (alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      try {
        ws.ping();
      } catch {
        // closing already
      }
    }
  }, intervalMs);
  timer.unref();
  return () => {
    clearInterval(timer);
    wss.off('connection', onConnection);
  };
}
