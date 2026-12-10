import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { JumpToLatest } from '../components/ChatWidgets';
import { agentActivity, toolActivityLabel } from './agentActivity';
import { isNearBottom, useStickToBottom } from './useStickToBottom';

afterEach(cleanup);

/** jsdom has no layout: give the scroll container fixed metrics driven by the test. */
function fakeLayout(el: HTMLElement, metrics: { scrollHeight: number; clientHeight: number }) {
  Object.defineProperty(el, 'scrollHeight', {
    configurable: true,
    get: () => metrics.scrollHeight,
  });
  Object.defineProperty(el, 'clientHeight', {
    configurable: true,
    get: () => metrics.clientHeight,
  });
}

function Chat({ onGrow }: { onGrow: (grow: () => void) => void }) {
  const [lines, setLines] = useState(1);
  useEffect(() => onGrow(() => setLines((n) => n + 1)), [onGrow]);
  const scroll = useStickToBottom(lines);
  return (
    <div>
      <div {...scroll.containerProps} data-testid="scroll">
        <div>{lines} lines</div>
      </div>
      {scroll.hasNew && <JumpToLatest onClick={scroll.jumpToLatest} />}
    </div>
  );
}

describe('useStickToBottom', () => {
  it('follows new content at the bottom, stops when scrolled up, offers Jump to latest', () => {
    const metrics = { scrollHeight: 1000, clientHeight: 200 };
    let grow = () => undefined as void;
    render(<Chat onGrow={(fn) => (grow = fn)} />);
    const el = screen.getByTestId('scroll');
    fakeLayout(el, metrics);

    // At the bottom: new content pins the view.
    metrics.scrollHeight = 1200;
    act(() => grow());
    expect(el.scrollTop).toBe(1200);

    // The reader scrolls up mid-stream: new tokens no longer move the view.
    fireEvent.wheel(el, { deltaY: -100 });
    el.scrollTop = 400;
    fireEvent.scroll(el);
    metrics.scrollHeight = 1400;
    act(() => grow());
    expect(el.scrollTop).toBe(400);
    const jump = screen.getByRole('button', { name: /jump to latest/i });

    // Jump to latest re-attaches and follows again.
    fireEvent.click(jump);
    expect(el.scrollTop).toBe(1400);
    expect(screen.queryByRole('button', { name: /jump to latest/i })).toBeNull();
    metrics.scrollHeight = 1600;
    act(() => grow());
    expect(el.scrollTop).toBe(1600);
  });

  it('re-attaches when the reader scrolls back to the bottom', () => {
    const metrics = { scrollHeight: 1000, clientHeight: 200 };
    let grow = () => undefined as void;
    render(<Chat onGrow={(fn) => (grow = fn)} />);
    const el = screen.getByTestId('scroll');
    fakeLayout(el, metrics);
    el.scrollTop = 100;
    fireEvent.scroll(el);
    metrics.scrollHeight = 1100;
    act(() => grow());
    expect(el.scrollTop).toBe(100);
    expect(screen.getByRole('button', { name: /jump to latest/i })).toBeTruthy();

    el.scrollTop = 890; // within the threshold of the bottom (1100 - 200 = 900)
    fireEvent.scroll(el);
    expect(screen.queryByRole('button', { name: /jump to latest/i })).toBeNull();
    metrics.scrollHeight = 1300;
    act(() => grow());
    expect(el.scrollTop).toBe(1300);
  });

  it('isNearBottom uses a small threshold', () => {
    expect(isNearBottom({ scrollHeight: 1000, clientHeight: 200, scrollTop: 800 })).toBe(true);
    expect(isNearBottom({ scrollHeight: 1000, clientHeight: 200, scrollTop: 770 })).toBe(true);
    expect(isNearBottom({ scrollHeight: 1000, clientHeight: 200, scrollTop: 700 })).toBe(false);
  });
});

describe('agentActivity', () => {
  const user = { kind: 'user' as const };
  it('is null when idle', () => {
    expect(agentActivity([user, { kind: 'assistant' }], false)).toBeNull();
  });
  it('thinks before the first token, responds while text streams', () => {
    expect(agentActivity([user], true)).toEqual({ label: 'Thinking…', animate: true });
    expect(agentActivity([user, { kind: 'assistant' }], true)?.label).toBe('Responding…');
    // After a finished tool the model is thinking again.
    expect(
      agentActivity([user, { kind: 'tool', tool: 'read_file', state: 'done' }], true)?.label,
    ).toBe('Thinking…');
  });
  it('names the running tool and waits (no animation) on approvals', () => {
    expect(
      agentActivity([user, { kind: 'tool', tool: 'run_command', state: 'running' }], true)?.label,
    ).toBe('Running command…');
    expect(toolActivityLabel('mcp__workspace__read_file')).toBe('Reading files…');
    expect(agentActivity([user, { kind: 'proposal' }], true)).toEqual({
      label: 'Waiting for your approval',
      animate: false,
    });
    expect(agentActivity([user, { kind: 'proposal', autoAccepted: true }], true)?.label).toBe(
      'Thinking…',
    );
  });
  it('only looks at the current turn', () => {
    expect(agentActivity([{ kind: 'proposal' }, { kind: 'assistant' }, user], true)?.label).toBe(
      'Thinking…',
    );
  });
});
