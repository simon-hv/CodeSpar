import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import { XTERM_OPTIONS, observeFit, safeFit } from './xtermSetup';

export interface OutputHandle {
  write: (data: string) => void;
  clear: () => void;
}

/**
 * Read-only xterm for Run/Test output (keeps test runners' ANSI colours). Always mounted; the
 * parent hides it when another bottom tab is selected.
 */
export function OutputView({ visible, ref }: { visible: boolean; ref: Ref<OutputHandle> }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<{ term: Terminal; fit: FitAddon } | null>(null);
  // Output written before the terminal exists (should not happen, but don't lose it).
  const pending = useRef<string[]>([]);

  useImperativeHandle(ref, () => ({
    write: (data) => {
      if (termRef.current) termRef.current.term.write(data);
      else pending.current.push(data);
    },
    clear: () => {
      pending.current = [];
      termRef.current?.term.reset();
    },
  }));

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const term = new Terminal({
      ...XTERM_OPTIONS,
      convertEol: true,
      disableStdin: true,
      cursorStyle: 'underline',
      cursorInactiveStyle: 'none',
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    termRef.current = { term, fit };
    for (const chunk of pending.current.splice(0)) term.write(chunk);
    const stopObserving = observeFit(fit, host);
    return () => {
      stopObserving();
      term.dispose();
      termRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!visible) return;
    const id = requestAnimationFrame(() => {
      const t = termRef.current;
      if (t && hostRef.current) safeFit(t.fit, hostRef.current);
    });
    return () => cancelAnimationFrame(id);
  }, [visible]);

  return <div ref={hostRef} className="h-full px-2 pt-1" data-testid="output" />;
}
