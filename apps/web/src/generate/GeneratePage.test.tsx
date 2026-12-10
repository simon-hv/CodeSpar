import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { GeneratePage } from './GeneratePage';
import {
  currentStage,
  emptyProgress,
  formatElapsed,
  progressFraction,
  reduceProgress,
} from './progress';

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

  it('builds a timestamped output log, stage and progress', () => {
    let s = emptyProgress;
    s = reduceProgress(s, { type: 'step', at, step: 'design', status: 'started' });
    s = reduceProgress(s, {
      type: 'step',
      at: '2026-12-09T10:01:05.000Z',
      step: 'design',
      status: 'done',
    });
    expect(s.log.map((l) => [l.tag, l.tone])).toEqual([
      ['design', 'run'],
      ['design', 'ok'],
    ]);
    expect(formatElapsed(s.startedAt, Date.parse(s.lastAt!))).toBe('01:05');
    expect(currentStage(s)).toBe('design');
    expect(progressFraction(s)).toBeCloseTo(0.3);
  });
});

describe('GeneratePage', () => {
  it('defaults to the URL tab and switches to pasted text', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <GeneratePage />
      </QueryClientProvider>,
    );
    const tabs = screen.getAllByRole('tab').map((t) => t.textContent);
    expect(tabs).toEqual(['offer url', 'offer.txt']);
    expect(document.activeElement).toBe(screen.getByLabelText('Job offer URL'));
    fireEvent.click(screen.getByRole('tab', { name: 'offer.txt' }));
    expect(screen.getByLabelText('Job offer text')).toBeTruthy();
    expect(screen.queryByLabelText('Job offer URL')).toBeNull();
    expect(screen.getByRole('button', { name: 'Generate' })).toBeTruthy();
  });
});
