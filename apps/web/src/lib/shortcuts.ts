import { useEffect, useRef } from 'react';

/**
 * Close-editor-tab shortcut.
 *
 * Ctrl/Cmd+W is what every IDE uses, but in a normal Chrome/Firefox tab the browser reserves it:
 * the page never sees the keydown and the browser tab closes. Pages only receive it in an
 * installed app window (PWA, `display: standalone`) or in API fullscreen with Keyboard Lock.
 * Ctrl/Cmd+Alt+W is never reserved, so it is the shortcut that works everywhere; plain
 * Ctrl/Cmd+W is still handled for the contexts where the browser lets it through.
 */
export type ShortcutEvent = Pick<
  KeyboardEvent,
  'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'
>;

export function isCloseTabShortcut(e: ShortcutEvent): boolean {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey) return false;
  const key = e.key.toLowerCase();
  if (key === 'w') return true;
  // macOS Option turns W into "∑": fall back to the physical key, but only when the produced
  // key is not another letter (on AZERTY the KeyW position is "z", which must not close tabs).
  return e.altKey && e.code === 'KeyW' && !/^[a-z]$/.test(key);
}

/**
 * Window-level, capture-phase listener so it runs before Monaco (which handles keys on its own
 * textarea) and before the terminal. The keydown is always cancelled, even with no tab open:
 * where the browser lets the page see Ctrl/Cmd+W, it must not close the page instead.
 */
export function useCloseTabShortcut(closeActive: () => void) {
  const latest = useRef(closeActive);
  useEffect(() => {
    latest.current = closeActive;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isCloseTabShortcut(e)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) latest.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
}

export function isMacPlatform(
  nav: Pick<Navigator, 'platform' | 'userAgent'> = navigator,
): boolean {
  return /Mac|iPhone|iPad/.test(nav.platform || nav.userAgent);
}

/** Label of the browser-safe alternative, shown in the tab's × tooltip. */
export function closeTabShortcutLabel(mac: boolean): string {
  return mac ? '⌥⌘W' : 'Ctrl+Alt+W';
}
