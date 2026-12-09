import { AgentServerMessage, type AgentClientMessage } from '@mock-coding/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { wsUrl } from './api';

/**
 * WebSocket to `/ws/sessions/:id/agent`. Reconnects with backoff after an unexpected close
 * (1000/4404 = session ended, stop). A dropped connection mid-turn stops the server turn; the
 * candidate can simply ask again (the event log keeps the transcript).
 */
export function useAgentSocket(
  sessionId: string,
  enabled: boolean,
  onMessage: (msg: AgentServerMessage) => void,
) {
  const [connected, setConnected] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const handler = useRef(onMessage);
  useEffect(() => {
    handler.current = onMessage;
  });

  useEffect(() => {
    if (!enabled) return;
    let ws: WebSocket | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let attempt = 0;

    const connect = () => {
      ws = new WebSocket(wsUrl(`/ws/sessions/${sessionId}/agent`));
      wsRef.current = ws;
      ws.onopen = () => {
        setConnected(true);
        setLastError(null);
      };
      ws.onmessage = (ev) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        const result = AgentServerMessage.safeParse(parsed);
        if (result.success) handler.current(result.data);
      };
      ws.onclose = (ev) => {
        setConnected(false);
        if (stopped || ev.code === 1000 || ev.code === 4404) return;
        attempt += 1;
        setLastError('Connection to the agent server lost; reconnecting…');
        retry = setTimeout(connect, Math.min(5000, 500 * 2 ** attempt));
      };
    };
    connect();

    return () => {
      stopped = true;
      clearTimeout(retry);
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
      wsRef.current = null;
      setConnected(false);
    };
  }, [sessionId, enabled]);

  const send = useCallback((msg: AgentClientMessage) => {
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    else setLastError('Not connected to the agent server.');
  }, []);

  return { connected, lastError, send };
}
