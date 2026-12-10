import type { AgentClientMessage, AgentServerMessage } from '@mock-coding/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { wsUrl } from './api';
import { createAgentConnection, type AgentConnection, type SocketLike } from './agentConnection';

const OFFLINE_MESSAGE = 'Connection to the agent server lost; reconnecting…';

/**
 * WebSocket to `/ws/sessions/:id/agent` (logic in agentConnection.ts): heartbeat, reconnect
 * with replay of the turn messages missed meanwhile, and a banner only after a short grace
 * delay. An in-flight turn keeps running server-side while the socket is briefly gone.
 */
export function useAgentSocket(
  sessionId: string,
  enabled: boolean,
  onMessage: (msg: AgentServerMessage) => void,
) {
  const [connected, setConnected] = useState(false);
  const [offline, setOffline] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const connRef = useRef<AgentConnection | null>(null);
  const handler = useRef(onMessage);
  useEffect(() => {
    handler.current = onMessage;
  });

  useEffect(() => {
    if (!enabled) return;
    const conn = createAgentConnection({
      url: wsUrl(`/ws/sessions/${sessionId}/agent`),
      // The DOM handler signatures (`this: WebSocket`, Event subclasses) are wider than needed.
      createSocket: (url) => new WebSocket(url) as unknown as SocketLike,
      onMessage: (msg) => handler.current(msg),
      onState: ({ connected: isConnected, status }) => {
        setConnected(isConnected);
        setOffline(status === 'offline');
        if (isConnected) setSendError(null);
      },
      log: (message) => console.info(`[agent ws] ${message}`),
    });
    connRef.current = conn;
    return () => {
      conn.close();
      connRef.current = null;
      setConnected(false);
      setOffline(false);
    };
  }, [sessionId, enabled]);

  const send = useCallback((msg: AgentClientMessage) => {
    if (connRef.current?.send(msg)) return true;
    setSendError('Not connected to the agent server.');
    return false;
  }, []);

  return { connected, lastError: offline ? OFFLINE_MESSAGE : sendError, send };
}
