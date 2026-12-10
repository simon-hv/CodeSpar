import { TerminalServerMessage, type TerminalClientMessage } from '@mock-coding/shared';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef, useState } from 'react';
import { wsUrl } from '../lib/api';
import { XTERM_OPTIONS, observeFit, safeFit } from './xtermSetup';

type Status = 'connecting' | 'open' | 'closed';

/**
 * Interactive shell in the session container (`/ws/sessions/:id/terminal`). Stays mounted while
 * hidden so the scrollback survives tab switches; refits when it becomes visible or resizes.
 */
export function TerminalView({ sessionId, visible }: { sessionId: string; visible: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<{ term: Terminal; fit: FitAddon } | null>(null);
  const [status, setStatus] = useState<Status>('connecting');
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const term = new Terminal({ ...XTERM_OPTIONS, cursorBlink: true });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    termRef.current = { term, fit };
    safeFit(fit, host);
    const stopObserving = observeFit(fit, host);

    let ws: WebSocket | undefined;
    const send = (msg: TerminalClientMessage) => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    };
    const onData = term.onData((data) => send({ type: 'input', data }));
    const onResize = term.onResize(({ cols, rows }) => send({ type: 'resize', cols, rows }));

    // Connect on the next tick: React StrictMode mounts effects twice in dev, and every shell
    // opened/closed is written to the session event log.
    const connectTimer = setTimeout(() => {
      setStatus('connecting');
      const socket = new WebSocket(
        wsUrl(`/ws/sessions/${sessionId}/terminal?cols=${term.cols}&rows=${term.rows}`),
      );
      ws = socket;
      socket.onopen = () => {
        setStatus('open');
        send({ type: 'resize', cols: term.cols, rows: term.rows });
      };
      socket.onmessage = (ev) => {
        let parsed;
        try {
          parsed = TerminalServerMessage.safeParse(JSON.parse(String(ev.data)));
        } catch {
          return;
        }
        if (!parsed.success) return;
        const msg = parsed.data;
        if (msg.type === 'output') term.write(msg.data);
        else if (msg.type === 'exit')
          term.write(`\r\n\x1b[90m[shell exited: ${msg.exitCode ?? '?'}]\x1b[0m\r\n`);
        else term.write(`\r\n\x1b[31m[terminal error: ${msg.message}]\x1b[0m\r\n`);
      };
      // The server pings every socket (25 s), so idle proxies no longer cut the shell.
      socket.onclose = (ev) => {
        console.info(`[terminal ws] closed (code ${ev.code}${ev.reason ? `, ${ev.reason}` : ''})`);
        setStatus('closed');
      };
    }, 0);

    return () => {
      clearTimeout(connectTimer);
      stopObserving();
      onData.dispose();
      onResize.dispose();
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
      term.dispose();
      termRef.current = null;
    };
  }, [sessionId, generation]);

  useEffect(() => {
    if (!visible) return;
    const t = termRef.current;
    const host = hostRef.current;
    if (!t || !host) return;
    const id = requestAnimationFrame(() => {
      safeFit(t.fit, host);
      t.term.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [visible, generation]);

  return (
    <div className="relative flex h-full flex-col" data-testid="terminal">
      {status === 'closed' && (
        <div className="flex shrink-0 items-center gap-2 border-b border-ide-border bg-ide-panel px-3 py-1 text-xs text-ide-muted">
          <span>Terminal disconnected.</span>
          <button
            type="button"
            className="rounded bg-ide-accent px-2 py-0.5 text-white"
            onClick={() => setGeneration((g) => g + 1)}
          >
            New terminal
          </button>
        </div>
      )}
      <div ref={hostRef} className="min-h-0 flex-1 px-2 pt-1" />
    </div>
  );
}
