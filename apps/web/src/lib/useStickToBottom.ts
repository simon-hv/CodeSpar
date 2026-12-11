import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/** Distance (px) from the bottom that still counts as "at the bottom". */
export const STICK_THRESHOLD_PX = 40;

export function isNearBottom(
  el: { scrollHeight: number; scrollTop: number; clientHeight: number },
  threshold = STICK_THRESHOLD_PX,
): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= threshold;
}

function pinToBottom(el: HTMLElement): void {
  el.scrollTop = el.scrollHeight;
}

const UP_KEYS = new Set(['PageUp', 'ArrowUp', 'Home']);

/**
 * Chat scrolling (agent panel, coach): follow new content only while the reader is at (or near)
 * the bottom. Scrolling up detaches at once (a wheel/touch/key scroll up wins over a streamed
 * token arriving in the same frame); scrolling back down re-attaches. `contentKey` changes when
 * content was added; while detached that raises `hasNew` (the "Jump to latest" button).
 *
 * Spread `containerProps` on the scroll container; its first child is observed for size changes
 * (a diff editor or markdown that grows after mount stays pinned too).
 */
export function useStickToBottom(contentKey: unknown) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const stuck = useRef(true);
  const touchY = useRef<number | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [hasNew, setHasNew] = useState(false);

  const setStuck = useCallback((value: boolean) => {
    stuck.current = value;
    setAtBottom(value);
    if (value) setHasNew(false);
  }, []);

  useLayoutEffect(() => {
    if (!container) return;
    if (stuck.current) pinToBottom(container);
    else setHasNew(true);
  }, [contentKey, container]);

  useEffect(() => {
    const content = container?.firstElementChild;
    if (!container || !content || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (stuck.current) pinToBottom(container);
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [container]);

  const jumpToLatest = useCallback(() => {
    if (container) pinToBottom(container);
    setStuck(true);
  }, [container, setStuck]);

  const containerProps = {
    ref: setContainer,
    onScroll: (event: { currentTarget: HTMLDivElement }) =>
      setStuck(isNearBottom(event.currentTarget)),
    // Detach before the next token can pin us back (the scroll event may only fire next frame).
    onWheel: (event: { deltaY: number }) => {
      if (event.deltaY < 0) setStuck(false);
    },
    onKeyDown: (event: { key: string }) => {
      if (UP_KEYS.has(event.key)) setStuck(false);
    },
    onTouchStart: (event: { touches: ArrayLike<{ clientY: number }> }) => {
      touchY.current = event.touches[0]?.clientY ?? null;
    },
    onTouchMove: (event: { touches: ArrayLike<{ clientY: number }> }) => {
      const y = event.touches[0]?.clientY;
      // Finger moving down = content scrolling up.
      if (y !== undefined && touchY.current !== null && y > touchY.current) setStuck(false);
      touchY.current = y ?? null;
    },
  };

  return {
    containerProps,
    atBottom,
    /** Detached and something arrived since: show "Jump to latest". */
    hasNew: hasNew && !atBottom,
    jumpToLatest,
  };
}
