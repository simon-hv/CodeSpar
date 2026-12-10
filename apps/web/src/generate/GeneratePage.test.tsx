import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeneratePage } from './GeneratePage';
import { describeInputs, readStoredJob, storeJob } from './jobStore';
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

const JOB_ID = '0123456789abcdef';

/** Minimal EventSource double: tests push events through `FakeEventSource.last`. */
class FakeEventSource {
  static readonly CLOSED = 2;
  static last: FakeEventSource | null = null;
  readyState = 1;
  onmessage: ((m: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  private readonly named = new Map<string, (m: { data: string }) => void>();
  constructor(readonly url: string) {
    FakeEventSource.last = this;
  }
  addEventListener(name: string, fn: (m: { data: string }) => void) {
    this.named.set(name, fn);
  }
  close() {
    this.readyState = 2;
  }
  emit(event: object) {
    act(() => this.onmessage?.({ data: JSON.stringify(event) }));
  }
  end(status: string) {
    act(() => this.named.get('end')?.({ data: JSON.stringify({ status }) }));
  }
}

function renderPage(fetchImpl: (url: string) => Response) {
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => Promise.resolve(fetchImpl(url))),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <GeneratePage />
    </QueryClientProvider>,
  );
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const runningJob = {
  id: JOB_ID,
  status: 'running',
  createdAt: at,
  inputs: { source: 'url', offerUrl: 'https://jobs.example.com/42', language: 'python' },
  events: [],
};

describe('GeneratePage reattach', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
    window.history.replaceState(null, '', '/');
    FakeEventSource.last = null;
  });

  it('reattaches to the job stored by this browser and restores progress, inputs and cancel', async () => {
    storeJob({ id: JOB_ID, seen: false });
    window.history.replaceState(null, '', '/generate');
    renderPage((url) =>
      url === `/api/generate/jobs/${JOB_ID}`
        ? json({ job: runningJob })
        : json({ error: 'not found' }, 404),
    );
    await waitFor(() => expect(FakeEventSource.last).not.toBeNull());
    expect(FakeEventSource.last?.url).toBe(`/api/generate/jobs/${JOB_ID}/events`);
    expect(window.location.search).toBe(`?job=${JOB_ID}`);
    expect(screen.getByTestId('inputs-summary').textContent).toBe(
      'https://jobs.example.com/42 · Python · difficulty from seniority',
    );
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    FakeEventSource.last?.emit({ type: 'step', at, step: 'design', status: 'started' });
    expect(screen.getByTestId('steps').textContent).toContain('design the exercise');

    FakeEventSource.last?.emit({
      type: 'done',
      at,
      valid: true,
      rounds: 1,
      title: 'Ledger',
      language: 'python',
      problemId: 'ledger-py',
    });
    FakeEventSource.last?.end('done');
    expect(screen.getByRole('button', { name: 'New problem' })).toBeTruthy();
    expect(screen.getByText(/saved as ledger-py/)).toBeTruthy();
    // Result shown: a later plain /generate visit opens the form again.
    expect(readStoredJob()).toEqual({ id: JOB_ID, seen: true });
  });

  it('says so when the job in the URL is gone (server restarted)', async () => {
    storeJob({ id: JOB_ID, seen: false });
    window.history.replaceState(null, '', `/generate?job=${JOB_ID}`);
    renderPage(() => json({ error: 'job not found' }, 404));
    await screen.findByText(/no longer knows this generation/);
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(readStoredJob()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New problem' }));
    expect(screen.getByRole('button', { name: 'Generate' })).toBeTruthy();
  });

  it('drops a stale stored job silently and shows the form', async () => {
    storeJob({ id: JOB_ID, seen: false });
    window.history.replaceState(null, '', '/generate');
    renderPage((url) =>
      url === '/api/generate/jobs' ? json({ jobs: [] }) : json({ error: 'job not found' }, 404),
    );
    await screen.findByRole('button', { name: 'Generate' });
    expect(readStoredJob()).toBeNull();
    expect(window.location.search).toBe('');
  });

  it('picks up a generation running on the server when nothing is stored', async () => {
    window.history.replaceState(null, '', '/generate');
    renderPage((url) =>
      url === '/api/generate/jobs'
        ? json({ jobs: [{ ...runningJob, events: undefined }] })
        : json({ job: runningJob }),
    );
    await waitFor(() => expect(FakeEventSource.last).not.toBeNull());
    expect(window.location.search).toBe(`?job=${JOB_ID}`);
  });
});

describe('describeInputs', () => {
  it('summarises pasted offers by length', () => {
    expect(
      describeInputs({ source: 'text', offerChars: 2345, difficulty: 'hard', durationMinutes: 45 }),
    ).toBe('pasted offer (2,345 chars) · language from the offer · hard · 45 min');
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
