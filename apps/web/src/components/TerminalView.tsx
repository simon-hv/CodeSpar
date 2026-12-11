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
 *
 * The session opens on another tab, so the host is often hidden at mount. xterm measures the
 * character cell on `open()` and a hidden host measures 0, which leaves the fit addon unable to
 * size the terminal (stuck at 80x24). So the terminal is attached to the DOM on first show; the
 * shell connects right away and its output is buffered until then.
 */
export function TerminalView({ sessionId, visible }: { sessionId: string; visible: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<{ term: Terminal; fit: FitAddon; attach: () => void } | null>(null);
  const [status, setStatus] = useState<Status>('connecting');
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const term = new Terminal({ ...XTERM_OPTIONS, cursorBlink: true });
    const fit = new FitAddon();
    term.loadAddon(fit);
    let stopObserving = () => {};
    let attached = false;
    const attach = () => {
      if (attached || host.clientWidth === 0 || host.clientHeight === 0) return;
      attached = true;
      term.open(host);
      safeFit(fit, host);
      stopObserving = observeFit(fit, host);
    };
    termRef.current = { term, fit, attach };
    attach();
    // Also attach when the host first gets a size (e.g. bottom panel expanded from 0 height).
    const pending = new ResizeObserver(() => {
      attach();
      if (attached) pending.disconnect();
    });
    if (!attached) pending.observe(host);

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
      pending.disconnect();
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
      t.attach();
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
