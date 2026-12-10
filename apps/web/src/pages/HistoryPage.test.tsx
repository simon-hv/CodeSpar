import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { SessionInfo, SessionListResponse, PublicProblem } from '@mock-coding/shared';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HistoryPage } from './HistoryPage';

const mocks = vi.hoisted(() => ({
  sessions: vi.fn<() => Promise<SessionListResponse>>(),
}));

vi.mock('../lib/api', () => ({ api: { sessions: mocks.sessions } }));

const renderWithClient = (ui: ReactElement) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
};

const problem: PublicProblem = {
  id: 'fixture',
  title: 'Fixture problem',
  language: 'typescript',
  difficulty: 'medium',
  durationMinutes: 45,
  source: 'seed' as const,
  commands: { test: 'npm test', run: 'npm start' },
  agent: { mode: 'edit' as const },
};

const session = (over: Partial<SessionInfo> = {}): SessionInfo => ({
  id: '0123456789abcdef',
  problemId: 'fixture',
  status: 'ended',
  createdAt: '2026-12-09T10:00:00.000Z',
  endedAt: '2026-12-09T11:00:00.000Z',
  endReason: 'user',
  problem,
  ...over,
});

const withDebrief = (score: number): SessionInfo =>
  session({
    debrief: {
      available: true,
      overallScore: score,
      axes: {
        understanding: 4,
        debugging: 3,
        agent_usage: 5,
        verification: 4,
        code_quality: 4,
        time_management: 3,
      },
      generatedAt: '2026-12-09T11:05:00.000Z',
    },
  });

afterEach(cleanup);

describe('HistoryPage', () => {
  it('lists ended sessions with their debrief scores and links to the report', async () => {
    mocks.sessions.mockResolvedValue({
      sessions: [
        withDebrief(4),
        session({
          id: 'fedcba9876543210',
          problemId: 'other',
          problem: { ...problem, id: 'other', title: 'Other problem' },
        }),
        session({
          id: '1111111111111111',
          problemId: 'running',
          status: 'running',
          endedAt: undefined,
          endReason: undefined,
        }),
      ],
    });

    renderWithClient(<HistoryPage />);

    expect(await screen.findByText('Fixture problem')).toBeTruthy();
    expect(screen.getByText('4/5')).toBeTruthy();
    expect(screen.getByText('Other problem')).toBeTruthy();
    expect(screen.getByText('No report')).toBeTruthy();
    expect(screen.queryByText(/running/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Report' }));
    expect(window.location.pathname).toBe('/report/0123456789abcdef');
  });

  it('shows an empty state when nothing has ended', async () => {
    mocks.sessions.mockResolvedValue({ sessions: [] });
    renderWithClient(<HistoryPage />);
    expect(await screen.findByText(/No completed sessions yet/)).toBeTruthy();
  });
});
