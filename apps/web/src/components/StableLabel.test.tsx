import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StableLabel } from './StableLabel';

describe('StableLabel', () => {
  it('renders every label in one cell but names the button after the visible one', () => {
    render(
      <button type="button">
        <StableLabel label="Starting…" labels={['Start session', 'Starting…']} />
      </button>,
    );
    const button = screen.getByRole('button', { name: 'Starting…' });
    const spans = button.querySelectorAll('span > span');
    expect([...spans].map((s) => s.textContent)).toEqual(['Start session', 'Starting…']);
    expect(spans[0]?.className).toContain('invisible');
    expect(spans[0]?.getAttribute('aria-hidden')).toBe('true');
    expect(spans[1]?.className).not.toContain('invisible');
    expect(spans[1]?.hasAttribute('aria-hidden')).toBe(false);
  });

  it('still shows a label missing from the reserved list', () => {
    render(
      <button type="button">
        <StableLabel label="Other" labels={['Save', 'Saving…']} />
      </button>,
    );
    expect(screen.getByRole('button', { name: 'Other' })).toBeTruthy();
  });
});
