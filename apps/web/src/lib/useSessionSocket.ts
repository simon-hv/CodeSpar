import { SessionWsMessage } from '@mock-coding/shared';
import { useEffect, useRef } from 'react';
import { wsUrl } from './api';

/**
 * Subscribes to `/ws/sessions/:id` (file watcher + lifecycle). Reconnects with backoff after an
 * unexpected close; stops for good once the session has ended or is unknown.
 */
export function useSessionSocket(
  sessionId: string,
  enabled: boolean,
  onMessage: (msg: SessionWsMessage) => void,
) {
  const handler = useRef(onMessage);
  useEffect(() => {
    handler.current = onMessage;
  });

  useEffect(() => {
    if (!enabled) return;
    let ws: WebSocket | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let stopped = false;

    const connect = () => {
      ws = new WebSocket(wsUrl(`/ws/sessions/${sessionId}`));
      ws.onmessage = (ev) => {
        let parsed;
        try {
          parsed = SessionWsMessage.safeParse(JSON.parse(String(ev.data)));
        } catch {
          return;
        }
        if (!parsed.success) return;
        attempt = 0;
        if (parsed.data.type === 'session_ended') stopped = true;
        handler.current(parsed.data);
      };
      ws.onclose = (ev) => {
        // 1000 = session ended normally, 4404 = unknown/ended session.
        if (stopped || ev.code === 1000 || ev.code === 4404) return;
        attempt += 1;
        retry = setTimeout(connect, Math.min(10_000, 500 * 2 ** attempt));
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
    };
  }, [sessionId, enabled]);
}
