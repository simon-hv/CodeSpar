import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { BottomPanel } from './BottomPanel';
import { BOTTOM_TABS } from './bottomTabs';

afterEach(cleanup);

describe('BottomPanel', () => {
  it('renders the four tabs with Terminal selected', () => {
    render(<BottomPanel />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual([...BOTTOM_TABS]);
    expect(screen.getByRole('tab', { name: 'Terminal' }).getAttribute('aria-selected')).toBe(
      'true',
    );
  });

  it('switches tab on click', () => {
    render(<BottomPanel />);
    fireEvent.click(screen.getByRole('tab', { name: 'Coach' }));
    expect(screen.getByRole('tab', { name: 'Coach' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel').textContent).toMatch(/Coach hints/);
  });
});
