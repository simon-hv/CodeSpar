import type { FitAddon } from '@xterm/addon-fit';
import type { ITerminalOptions } from '@xterm/xterm';

export const XTERM_OPTIONS: ITerminalOptions = {
  fontFamily: "'JetBrains Mono Variable', ui-monospace, SFMono-Regular, Menlo, monospace",
  fontSize: 12,
  scrollback: 5000,
  theme: {
    background: '#181818',
    foreground: '#cccccc',
    cursor: '#cccccc',
    selectionBackground: '#264f78',
  },
};

/** Fits the terminal to its host, skipping hidden (0-size) hosts. */
export function safeFit(fit: FitAddon, host: HTMLElement) {
  if (host.clientWidth === 0 || host.clientHeight === 0) return;
  try {
    fit.fit();
  } catch {
    // transient layout state
  }
}

/**
 * Refits on host resize. Deferred to the next frame: resizing the terminal inside the
 * ResizeObserver callback triggers "ResizeObserver loop completed with undelivered notifications".
 */
export function observeFit(fit: FitAddon, host: HTMLElement): () => void {
  let frame = 0;
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => safeFit(fit, host));
  });
  observer.observe(host);
  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
  };
}
