import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { GeneratePage } from './GeneratePage';
import { emptyProgress, reduceProgress } from './progress';

afterEach(cleanup);

const at = '2026-12-09T10:00:00.000Z';

describe('reduceProgress', () => {
  it('tracks steps per round, offer, validations and the final result', () => {
    let s = emptyProgress;
    s = reduceProgress(s, { type: 'step', at, step: 'validate', status: 'started', round: 1 });
    s = reduceProgress(s, {
      type: 'step',
      at,
      step: 'validate',
      status: 'done',
      round: 1,
      message: 'invalid',
    });
    s = reduceProgress(s, { type: 'step', at, step: 'validate', status: 'started', round: 2 });
    expect(s.steps.map((r) => [r.step, r.round, r.status])).toEqual([
      ['validate', 1, 'done'],
      ['validate', 2, 'started'],
    ]);
    s = reduceProgress(s, {
      type: 'done',
      at,
      valid: true,
      rounds: 2,
      title: 'Ledger',
      language: 'typescript',
      problemId: 'ledger-ts',
    });
    expect(s.done?.problemId).toBe('ledger-ts');
    s = reduceProgress(s, { type: 'error', at, message: 'boom' });
    expect(s.error).toBe('boom');
  });
});

describe('GeneratePage', () => {
  it('switches between URL and pasted text', () => {
    render(<GeneratePage />);
    expect(screen.getByLabelText('Job offer URL')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Paste text' }));
    expect(screen.getByLabelText('Job offer text')).toBeTruthy();
    expect(screen.queryByLabelText('Job offer URL')).toBeNull();
    expect(screen.getByRole('button', { name: 'Generate' })).toBeTruthy();
  });
});
