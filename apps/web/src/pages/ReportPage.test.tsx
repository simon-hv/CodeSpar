import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DebriefReport, PublicDebriefReport } from '@mock-coding/shared';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReportPage } from './ReportPage';

const mocks = vi.hoisted(() => ({
  report: vi.fn<(id: string) => Promise<PublicDebriefReport>>(),
  reportWithSolution: vi.fn<(id: string) => Promise<DebriefReport>>(),
}));

vi.mock('../lib/api', () => ({
  api: { report: mocks.report, reportWithSolution: mocks.reportWithSolution },
}));

const renderWithClient = (ui: ReactElement) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
};

const baseScores = [
  {
    axis: 'understanding',
    weight: 0.2,
    score: 4,
    justification: 'Read the brief and explored the code before editing.',
  },
  {
    axis: 'debugging',
    weight: 0.25,
    score: 3,
    justification: 'Reproduced the failure, formed a hypothesis, then verified the fix.',
  },
  {
    axis: 'agent_usage',
    weight: 0.2,
    score: 5,
    justification: 'Precise prompts and reviewed every diff.',
  },
  {
    axis: 'verification',
    weight: 0.15,
    score: 4,
    justification: 'Ran the tests and checked edge cases.',
  },
  { axis: 'code_quality', weight: 0.1, score: 4, justification: 'Small, focused diff.' },
  { axis: 'time_management', weight: 0.1, score: 3, justification: 'Finished with time to spare.' },
];

/** The public projection is structured-only: scores without justifications, no coach prose. */
const publicScores = baseScores.map(({ axis, weight, score }) => ({ axis, weight, score }));

const publicReport = (over: Partial<PublicDebriefReport> = {}): PublicDebriefReport =>
  ({
    schemaVersion: 1,
    status: 'complete',
    sessionId: '0123456789abcdef',
    problemId: 'fixture',
    problemTitle: 'Fixture problem',
    endReason: 'user',
    endedAt: '2026-12-09T11:00:00.000Z',
    durationMs: 600_000,
    tests: {
      ran: true,
      visible: {
        command: 'npm test',
        exitCode: 0,
        durationMs: 1200,
        passed: true,
        outputTail: 'all tests passed',
        truncated: false,
      },
      graded: { ran: true, exitCode: 1, durationMs: 2000, passed: false, outputAvailable: false },
      hiddenTestsCopied: true,
    },
    bugs: [{ status: 'fixed' }],
    feature: { status: 'implemented' },
    timeline: [
      'End-of-session visible tests: exit 0 — passed.',
      'End-of-session grading with hidden tests: exit 1 — failed.',
      'Session ended (user).',
    ],
    scores: publicScores,
    overallScore: 4,
    generatedAt: '2026-12-09T11:05:00.000Z',
    ...over,
  }) as PublicDebriefReport;

const fullReport = (over: Partial<DebriefReport> = {}): DebriefReport =>
  ({
    schemaVersion: 1,
    status: 'complete',
    sessionId: '0123456789abcdef',
    problemId: 'fixture',
    problemTitle: 'Fixture problem',
    endReason: 'user',
    startedAt: '2026-12-09T10:50:00.000Z',
    endedAt: '2026-12-09T11:00:00.000Z',
    durationMs: 600_000,
    tests: {
      ran: true,
      visible: {
        command: 'npm test',
        exitCode: 0,
        durationMs: 1200,
        passed: true,
        outputTail: 'all tests passed',
        truncated: false,
      },
      graded: {
        command: 'npm test -- --hidden',
        exitCode: 1,
        durationMs: 2000,
        passed: false,
        outputTail: 'hidden failure CANARY_OUTPUT',
        truncated: false,
      },
      hiddenTestsCopied: true,
    },
    bugs: [
      {
        id: 'deadbeef-bug-a',
        location: 'src/a.ts:12',
        status: 'fixed',
        evidence: 'Full bug evidence: fixed the off-by-one after reproducing it.',
      },
      {
        id: 'deadbeef-bug-b',
        location: 'src/b.ts:4',
        status: 'not_fixed',
        evidence: 'Full bug evidence: the guard was never changed.',
      },
    ],
    feature: {
      status: 'implemented',
      summary: 'Full feature summary: added the summary command and its tests.',
      acceptance: ['hidden acceptance one', 'hidden acceptance two'],
    },
    timeline: [
      'Full timeline: explored the code.',
      'Full timeline: fixed the bug.',
      'Full timeline: ran the tests.',
    ],
    scores: baseScores,
    overallScore: 4,
    improvements: ['Full improvement one.', 'Full improvement two.', 'Full improvement three.'],
    generatedAt: '2026-12-09T11:05:00.000Z',
    reveal: { solution: '--- a/src/a.ts\n+return a + 1;\n', notes: 'Interviewer notes CANARY' },
    ...over,
  }) as DebriefReport;

afterEach(cleanup);

describe('ReportPage', () => {
  it('renders the public report and reveals hidden details only behind “Show solution”', async () => {
    mocks.report.mockResolvedValue(publicReport());
    mocks.reportWithSolution.mockResolvedValue(fullReport());

    renderWithClient(<ReportPage sessionId="0123456789abcdef" />);

    expect(await screen.findByText('Fixture problem')).toBeTruthy();
    expect(screen.getByText('Overall 4/5')).toBeTruthy();
    // Public projection: bug evidence is withheld (statuses only); the full report has it.
    expect(screen.getByText('Details are available after revealing the solution.')).toBeTruthy();
    expect(screen.queryByText('Fixed the off-by-one in the counter.')).toBeNull();
    // Public projection: no coach prose at all — placeholders point at the reveal.
    expect(
      screen.getAllByText('Justification is available after revealing the report.').length,
    ).toBe(baseScores.length);
    expect(
      screen.getByText('The coach’s summary is available after revealing the report.'),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'The three improvements are part of the full report and appear after revealing the solution.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Debugging')).toBeTruthy();
    // Public projection: the deterministic timeline, not the coach's.
    expect(
      screen.getByText('End-of-session grading with hidden tests: exit 1 — failed.'),
    ).toBeTruthy();
    expect(screen.queryByText('Full timeline: explored the code.')).toBeNull();
    expect(screen.queryByText('Full improvement one.')).toBeNull();
    expect(
      screen.queryByText('Reproduced the failure, formed a hypothesis, then verified the fix.'),
    ).toBeNull();
    expect(screen.queryByText('Full timeline: explored the code.')).toBeNull();
    expect(screen.queryByText('Full improvement one.')).toBeNull();
    expect(
      screen.queryByText('Full bug evidence: fixed the off-by-one after reproducing it.'),
    ).toBeNull();
    expect(
      screen.queryByText('Full feature summary: added the summary command and its tests.'),
    ).toBeNull();

    // Public projection: no hidden ids, locations, acceptance or hidden output.
    expect(screen.queryByText('deadbeef-bug-a')).toBeNull();
    expect(screen.queryByText('src/a.ts:12')).toBeNull();
    expect(screen.queryByText('hidden acceptance one')).toBeNull();
    expect(screen.queryByText('CANARY_OUTPUT')).toBeNull();
    expect(screen.getByText(/Hidden test output is hidden/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Show solution' }));

    await waitFor(() => expect(mocks.reportWithSolution).toHaveBeenCalledWith('0123456789abcdef'));
    expect(await screen.findByText('deadbeef-bug-a')).toBeTruthy();
    expect(screen.getAllByText(/src\/a\.ts:12/).length).toBeGreaterThan(0);
    expect(screen.getByText('hidden acceptance one')).toBeTruthy();
    expect(screen.getByText(/CANARY_OUTPUT/)).toBeTruthy();
    expect(screen.getByText(/Interviewer notes CANARY/)).toBeTruthy();
    // Revealed: the full report's coach prose, matching `?reveal=1`.
    expect(
      screen.getByText('Reproduced the failure, formed a hypothesis, then verified the fix.'),
    ).toBeTruthy();
    expect(screen.getByText('Full timeline: explored the code.')).toBeTruthy();
    expect(screen.getByText('Full improvement one.')).toBeTruthy();
    expect(
      screen.getByText('Full bug evidence: fixed the off-by-one after reproducing it.'),
    ).toBeTruthy();
    expect(
      screen.getByText('Full feature summary: added the summary command and its tests.'),
    ).toBeTruthy();
    expect(screen.queryByText('[redacted]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Hide solution' })).toBeTruthy();
  });

  it('shows the unavailable state when the coach could not produce a report', async () => {
    mocks.report.mockResolvedValue(
      publicReport({
        status: 'unavailable',
        overallScore: undefined,
        improvements: undefined,
        error: 'coach timeout',
      }),
    );
    renderWithClient(<ReportPage sessionId="0123456789abcdef" />);
    expect(await screen.findByText('coach timeout')).toBeTruthy();
    expect(screen.getByText(/The coach could not produce a report/)).toBeTruthy();
  });
});
