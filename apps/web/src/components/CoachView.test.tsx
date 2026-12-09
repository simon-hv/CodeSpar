import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { CoachHistoryEntry, CoachReply } from '@mock-coding/shared';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CoachView } from './CoachView';

const mocks = vi.hoisted(() => ({
  coachReply: vi.fn<(id: string, question?: string) => Promise<CoachReply>>(),
  coachHistory: vi.fn<(id: string) => Promise<{ entries: CoachHistoryEntry[] }>>(),
}));

vi.mock('../lib/api', () => ({
  api: { coachReply: mocks.coachReply, coachHistory: mocks.coachHistory },
}));

const renderWithClient = (ui: ReactElement) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
};

const reply = (over: Partial<CoachReply> = {}): CoachReply => ({
  ts: '2026-12-09T10:00:00.000Z',
  hint: 'Hint text',
  level: 0,
  topic: 'off-by-one-pagination',
  bugId: 'off-by-one-pagination',
  blocked: false,
  source: 'model',
  ...over,
});

const entry = (over: Partial<CoachHistoryEntry> = {}): CoachHistoryEntry => ({
  ts: '2026-12-09T10:00:00.000Z',
  hint: 'First hint.',
  level: 0,
  topic: 'off-by-one-pagination',
  ...over,
});

afterEach(cleanup);

describe('CoachView', () => {
  it('loads the history and shows a new hint after asking with a question', async () => {
    mocks.coachHistory.mockResolvedValue({ entries: [entry()] });
    mocks.coachReply.mockResolvedValue(
      reply({ hint: 'Second hint.', level: 1, ts: '2026-12-09T10:01:00.000Z' }),
    );

    renderWithClient(<CoachView sessionId="0123456789abcdef" live />);

    expect(await screen.findByText('First hint.')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText(/optional/i), {
      target: { value: 'the last page drops an entry' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask coach' }));

    await waitFor(() => expect(screen.getByText('Second hint.')).toBeTruthy());
    expect(mocks.coachReply).toHaveBeenCalledWith(
      '0123456789abcdef',
      'the last page drops an entry',
    );
    expect(screen.getByText(/L2/)).toBeTruthy();
    expect(screen.getByText(/Q: the last page drops an entry/)).toBeTruthy();
  });

  it('asks a general hint when the question is empty', async () => {
    mocks.coachHistory.mockResolvedValue({ entries: [] });
    mocks.coachReply.mockResolvedValue(
      reply({ hint: 'A general nudge.', topic: 'general', bugId: undefined }),
    );

    renderWithClient(<CoachView sessionId="0123456789abcdef" live />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ask coach' }));

    await waitFor(() => expect(screen.getByText('A general nudge.')).toBeTruthy());
    expect(mocks.coachReply).toHaveBeenCalledWith('0123456789abcdef', undefined);
  });

  it('tells the user when the coach fell back to a safe hint', async () => {
    mocks.coachHistory.mockResolvedValue({ entries: [] });
    mocks.coachReply.mockResolvedValue(
      reply({ hint: 'Reproduce the failure first.', blocked: true, source: 'fallback' }),
    );

    renderWithClient(<CoachView sessionId="0123456789abcdef" live />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ask coach' }));

    await waitFor(() => expect(screen.getByText('Reproduce the failure first.')).toBeTruthy());
    expect(screen.getByText(/blocked from writing code\/patch text/)).toBeTruthy();
  });

  it('shows the error when the coach request fails', async () => {
    mocks.coachHistory.mockResolvedValue({ entries: [] });
    mocks.coachReply.mockRejectedValue(new Error('Coach unavailable.'));

    renderWithClient(<CoachView sessionId="0123456789abcdef" live />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ask coach' }));

    expect(await screen.findByText('Coach unavailable.')).toBeTruthy();
  });

  it('disables the input and the button when the session ended', async () => {
    mocks.coachHistory.mockResolvedValue({ entries: [] });

    renderWithClient(<CoachView sessionId="0123456789abcdef" live={false} />);

    expect(await screen.findByText('Session ended')).toBeTruthy();
    expect((screen.getByPlaceholderText(/optional/i) as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Ask coach' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});
