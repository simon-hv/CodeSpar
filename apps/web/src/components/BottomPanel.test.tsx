import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BottomPanel, type BottomPanelProps } from './BottomPanel';
import { BOTTOM_TABS, DEFAULT_BOTTOM_TAB, type BottomTab } from './bottomTabs';

afterEach(cleanup);

const panels: Record<BottomTab, string> = {
  Terminal: 'terminal here',
  Output: 'output here',
  Brief: 'brief here',
  Coach: 'Coach hints',
};

function Harness(props: Partial<BottomPanelProps>) {
  const [tab, setTab] = useState<BottomTab>('Terminal');
  return (
    <BottomPanel
      tab={tab}
      onTabChange={setTab}
      panels={panels}
      run={{ running: null }}
      canRun
      onRun={() => {}}
      onStop={() => {}}
      {...props}
    />
  );
}

const visiblePanel = () => screen.getAllByRole('tabpanel').find((p) => !p.hidden);

describe('bottom tabs', () => {
  it('opens sessions on the Brief tab and keeps the tab order', () => {
    expect(DEFAULT_BOTTOM_TAB).toBe('Brief');
    expect([...BOTTOM_TABS]).toEqual(['Terminal', 'Output', 'Brief', 'Coach']);
  });
});

describe('BottomPanel', () => {
  it('renders the four tabs with Terminal selected', () => {
    render(<Harness />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual([...BOTTOM_TABS]);
    expect(screen.getByRole('tab', { name: 'Terminal' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(visiblePanel()?.textContent).toBe('terminal here');
  });

  it('switches tab on click and keeps the other panels mounted', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('tab', { name: 'Coach' }));
    expect(screen.getByRole('tab', { name: 'Coach' }).getAttribute('aria-selected')).toBe('true');
    expect(visiblePanel()?.textContent).toMatch(/Coach hints/);
    expect(screen.getByText('terminal here', { ignore: false })).toBeTruthy();
  });

  it('runs commands, shows Stop while running, and disables Run without a run command', () => {
    const onRun = vi.fn();
    const onStop = vi.fn();
    const { rerender } = render(<Harness onRun={onRun} onStop={onStop} canRun={false} />);
    expect((screen.getByRole('button', { name: '▶ Run' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(onRun).toHaveBeenCalledWith('test');

    rerender(<Harness onRun={onRun} onStop={onStop} run={{ running: 'test' }} />);
    fireEvent.click(screen.getByRole('button', { name: '■ Stop test' }));
    expect(onStop).toHaveBeenCalled();
  });
});
