import type { SessionInfo } from '@mock-coding/shared';
import { useQuery } from '@tanstack/react-query';
import { TopBar } from '../components/TopBar';
import { api } from '../lib/api';
import { navigate } from '../lib/router';

const AXIS_LABELS: Record<string, string> = {
  understanding: 'Understanding',
  debugging: 'Debugging',
  agent_usage: 'Agent usage',
  verification: 'Verification',
  code_quality: 'Code quality',
  time_management: 'Time management',
};

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** SPEC §7 sessions history: past sessions with their debrief scores. */
export function HistoryPage() {
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: api.sessions });

  if (sessions.error) {
    return (
      <div className="flex h-full flex-col">
        <TopBar title="Sessions history" />
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm">
          <h2 className="text-lg text-white">Could not load sessions</h2>
          <p className="text-ide-muted">{errorText(sessions.error)}</p>
          <button
            type="button"
            className="rounded bg-ide-border px-3 py-1 text-xs text-white hover:brightness-125"
            onClick={() => navigate('/')}
          >
            Back to problems
          </button>
        </div>
      </div>
    );
  }
  if (!sessions.data) return <div className="p-8 text-sm text-ide-muted">Loading sessions…</div>;

  const ended = sessions.data.sessions
    .filter((session) => session.status === 'ended')
    .sort((a, b) => (b.endedAt ?? b.createdAt).localeCompare(a.endedAt ?? a.createdAt));

  return (
    <div className="flex h-full flex-col">
      <TopBar title="Sessions history" />
      <header className="flex items-center gap-3 border-b border-ide-border bg-ide-bar px-6 py-3">
        <button
          type="button"
          className="text-xs text-ide-muted hover:text-white"
          onClick={() => navigate('/')}
        >
          ← Problems
        </button>
        <h1 className="flex-1 text-sm font-semibold text-white">Past sessions</h1>
        <span className="text-xs text-ide-muted">{ended.length} ended</span>
      </header>

      <main className="flex-1 overflow-auto">
        <div className="mx-auto max-w-4xl px-6 py-6">
          {ended.length === 0 && (
            <p className="text-sm text-ide-muted">
              No completed sessions yet. Start one from the problems page.
            </p>
          )}
          <ul className="divide-y divide-ide-border overflow-hidden rounded-md border border-ide-border bg-ide-panel">
            {ended.map((session) => (
              <SessionRow key={session.id} session={session} />
            ))}
          </ul>
        </div>
      </main>
    </div>
  );
}

function SessionRow({ session }: { session: SessionInfo }) {
  const debrief = session.debrief;
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-white">
          {session.problem?.title ?? session.problemId}
        </p>
        <p className="text-xs text-ide-muted">
          {new Date(session.endedAt ?? session.createdAt).toLocaleString()}
          {session.endReason ? ` · ended (${session.endReason})` : ''}
        </p>
      </div>
      {debrief?.available && debrief.overallScore !== undefined ? (
        <div className="flex items-center gap-2">
          <span className="rounded bg-green-900 px-2 py-0.5 text-xs font-semibold text-green-200">
            {debrief.overallScore}/5
          </span>
          <span className="hidden text-xs text-ide-muted md:inline">
            {Object.entries(debrief.axes ?? {})
              .slice(0, 3)
              .map(([axis, score]) => `${AXIS_LABELS[axis] ?? axis} ${score}`)
              .join(' · ')}
          </span>
        </div>
      ) : (
        <span
          className="rounded bg-ide-border px-2 py-0.5 text-xs text-ide-muted"
          title={debrief?.error}
        >
          No report
        </span>
      )}
      <button
        type="button"
        className="rounded bg-ide-border px-2 py-1 text-xs text-white hover:brightness-125"
        onClick={() => navigate(`/report/${session.id}`)}
      >
        {debrief?.available ? 'Report' : 'View'}
      </button>
    </li>
  );
}
