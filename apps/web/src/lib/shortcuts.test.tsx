import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  closeTabShortcutLabel,
  isCloseTabShortcut,
  isMacPlatform,
  useCloseTabShortcut,
  type ShortcutEvent,
} from './shortcuts';

const ev = (over: Partial<ShortcutEvent>): ShortcutEvent => ({
  key: 'w',
  code: 'KeyW',
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...over,
});

describe('isCloseTabShortcut', () => {
  it.each([
    ['Ctrl+W', ev({ ctrlKey: true })],
    ['Cmd+W', ev({ metaKey: true })],
    ['Ctrl+Alt+W', ev({ ctrlKey: true, altKey: true })],
    ['Cmd+Option+W on macOS (key is ∑)', ev({ metaKey: true, altKey: true, key: '∑' })],
    ['caps lock', ev({ ctrlKey: true, key: 'W' })],
    ['AZERTY: physical KeyZ produces w', ev({ ctrlKey: true, code: 'KeyZ' })],
  ])('matches %s', (_, e) => expect(isCloseTabShortcut(e)).toBe(true));

  it.each([
    ['plain w', ev({})],
    ['Alt+W', ev({ altKey: true, key: '∑' })],
    ['Ctrl+Shift+W (close window)', ev({ ctrlKey: true, shiftKey: true, key: 'W' })],
    ['Ctrl+S', ev({ ctrlKey: true, key: 's', code: 'KeyS' })],
    ['AZERTY Ctrl+Z (physical KeyW)', ev({ ctrlKey: true, key: 'z', code: 'KeyW' })],
    ['AZERTY Ctrl+Alt+Z (physical KeyW)', ev({ ctrlKey: true, altKey: true, key: 'z' })],
  ])('ignores %s', (_, e) => expect(isCloseTabShortcut(e)).toBe(false));
});

describe('useCloseTabShortcut', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  const press = (target: EventTarget, init: KeyboardEventInit) => {
    const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(e);
    return e;
  };

  it('closes the active tab and cancels the browser default', () => {
    const close = vi.fn();
    renderHook(() => useCloseTabShortcut(close));
    const e = press(window, { key: 'w', code: 'KeyW', ctrlKey: true, altKey: true });
    expect(close).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
  });

  it('runs before an editor that swallows the key (capture phase)', () => {
    const close = vi.fn();
    const editorKey = vi.fn();
    renderHook(() => useCloseTabShortcut(close));
    const textarea = document.createElement('textarea');
    textarea.addEventListener('keydown', (e) => {
      editorKey();
      e.stopPropagation();
    });
    document.body.append(textarea);
    press(textarea, { key: 'w', code: 'KeyW', metaKey: true });
    expect(close).toHaveBeenCalledTimes(1);
    expect(editorKey).not.toHaveBeenCalled();
  });

  it('ignores auto-repeat and other keys, and uses the latest callback', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender, unmount } = renderHook(
      ({ cb }: { cb: () => void }) => useCloseTabShortcut(cb),
      { initialProps: { cb: first } },
    );
    rerender({ cb: second });
    press(window, { key: 'w', code: 'KeyW', ctrlKey: true, repeat: true });
    const other = press(window, { key: 's', code: 'KeyS', ctrlKey: true });
    press(window, { key: 'w', code: 'KeyW', ctrlKey: true });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(other.defaultPrevented).toBe(false);
    unmount();
    press(window, { key: 'w', code: 'KeyW', ctrlKey: true });
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe('shortcut label', () => {
  it('detects macOS and formats the alternative', () => {
    expect(isMacPlatform({ platform: 'MacIntel', userAgent: '' })).toBe(true);
    expect(isMacPlatform({ platform: 'Linux aarch64', userAgent: '' })).toBe(false);
    expect(closeTabShortcutLabel(true)).toBe('⌥⌘W');
    expect(closeTabShortcutLabel(false)).toBe('Ctrl+Alt+W');
  });
});
