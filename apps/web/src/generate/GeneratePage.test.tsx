import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
    expect(progressFraction(s)).toBeCloseTo(4 / 11);
  });

  it('keeps the company profile and logs the research progress', () => {
    let s = emptyProgress;
    s = reduceProgress(s, {
      type: 'step',
      at,
      step: 'research',
      status: 'started',
      message: 'Researching Acme Pay…',
    });
    s = reduceProgress(s, { type: 'company', at, profile: PROFILE });
    s = reduceProgress(s, {
      type: 'step',
      at,
      step: 'research',
      status: 'done',
      message: '2 pages read · acmepay.com',
    });
    expect(s.company).toEqual(PROFILE);
    const offer = {
      company: 'Acme Pay',
      product: 'Invoicing',
      stack: [],
      seniority: 'mid',
      domain: 'Invoice reminders',
      language: 'typescript' as const,
    };
    s = reduceProgress(s, { type: 'offer', at, offer });
    s = reduceProgress(s, { type: 'offer', at, offer: { ...offer, domain: 'Dunning schedules' } });
    expect(s.offer?.domain).toBe('Dunning schedules');
    expect(s.log.map((l) => l.text)).toEqual([
      'Researching Acme Pay…',
      'Acme Pay profile · 2 business entities · stack: TypeScript, Kafka · 2 sources',
      'Research the company · 2 pages read · acmepay.com',
      'Acme Pay, Invoicing · stack:  · seniority: mid',
      'mini-domain: Dunning schedules',
    ]);
  });
});

const PROFILE = {
  company: 'Acme Pay',
  website: 'https://www.acmepay.com',
  summary: 'Invoices and payment links for SMBs.',
  entities: ['invoice', 'payment link'],
  stack: ['TypeScript', 'Kafka'],
  engineering: ['Event-driven ledger'],
  scale: '20,000 customers',
  interviewFormat: 'unknown',
  sources: ['https://lite.duckduckgo.com/lite/?q=Acme', 'https://www.acmepay.com/about'],
};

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

  it('offers to paste the text when the offer site blocked the fetch', async () => {
    const message = 'www.glassdoor.fr blocked automated access — paste the offer text instead';
    class FakeEventSource {
      static CLOSED = 2;
      readyState = 1;
      onmessage: ((m: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      private listeners = new Map<string, () => void>();
      constructor() {
        setTimeout(() => {
          this.onmessage?.({ data: JSON.stringify({ type: 'error', at, message }) });
          this.listeners.get('end')?.();
        }, 0);
      }
      addEventListener(name: string, fn: () => void) {
        this.listeners.set(name, fn);
      }
      close() {}
    }
    vi.stubGlobal('EventSource', FakeEventSource);
    window.history.replaceState(null, '', '/generate?job=0123456789abcdef');
    render(
      <QueryClientProvider client={new QueryClient()}>
        <GeneratePage />
      </QueryClientProvider>,
    );
    expect((await screen.findByRole('status')).textContent).toContain(message);
    fireEvent.click(screen.getByRole('button', { name: 'Paste the offer text' }));
    expect(screen.getByLabelText('Job offer text')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'offer.txt' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', '/');
  });

  it('shows the company profile of a job', async () => {
    class FakeEventSource {
      static CLOSED = 2;
      readyState = 1;
      onmessage: ((m: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        setTimeout(() => {
          this.onmessage?.({ data: JSON.stringify({ type: 'company', at, profile: PROFILE }) });
        }, 0);
      }
      addEventListener() {}
      close() {}
    }
    vi.stubGlobal('EventSource', FakeEventSource);
    window.history.replaceState(null, '', '/generate?job=0123456789abcdef');
    render(
      <QueryClientProvider client={new QueryClient()}>
        <GeneratePage />
      </QueryClientProvider>,
    );
    const panel = await screen.findByTestId('company-profile');
    expect(panel.textContent).toContain('Invoices and payment links for SMBs.');
    expect(panel.textContent).toContain('payment link');
    expect(panel.textContent).toContain('20,000 customers');
    expect(panel.textContent).not.toContain('Interview format'); // unknown → hidden
    const links = [...panel.querySelectorAll('a')].map((a) => [a.textContent, a.href]);
    expect(links).toEqual([
      ['web search', 'https://lite.duckduckgo.com/lite/?q=Acme'],
      ['acmepay.com/about', 'https://www.acmepay.com/about'],
    ]);
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', '/');
  });
});
