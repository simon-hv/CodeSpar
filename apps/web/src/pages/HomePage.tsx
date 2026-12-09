import type { PublicProblem, SessionInfo } from '@mock-coding/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { TopBar } from '../components/TopBar';
import { api } from '../lib/api';
import { navigate } from '../lib/router';

const DIFFICULTY_CLASS: Record<PublicProblem['difficulty'], string> = {
  easy: 'bg-green-900 text-green-200',
  medium: 'bg-amber-900 text-amber-200',
  hard: 'bg-red-900 text-red-200',
};

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Problem picker (PublicProblem only) + running/recent sessions. */
export function HomePage() {
  const queryClient = useQueryClient();
  const problems = useQuery({ queryKey: ['problems'], queryFn: api.problems });
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: api.sessions });

  const start = useMutation({
    mutationFn: (problemId: string) => api.createSession(problemId),
    onSuccess: (res) => {
      queryClient.setQueryData(['session', res.session.id], res);
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
      navigate(`/session/${res.session.id}`);
    },
  });

  const running = sessions.data?.sessions.filter((s) => s.status === 'running') ?? [];
  const recent = sessions.data?.sessions.filter((s) => s.status === 'ended').slice(0, 10) ?? [];

  return (
    <div className="flex h-full flex-col">
      <TopBar title="Pick a problem" />
      <main className="flex-1 overflow-auto">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-8 pt-6">
          <h1 className="text-lg font-semibold text-white">Interview practice</h1>
          <button
            type="button"
            onClick={() => navigate('/history')}
            className="rounded border border-ide-border px-3 py-1 text-xs text-white hover:brightness-125"
          >
            Sessions history →
          </button>
        </div>
        <div className="mx-auto max-w-5xl space-y-8 px-8 py-6">
          {running.length > 0 && (
            <section aria-labelledby="running-heading">
              <h2 id="running-heading" className="mb-3 text-sm font-semibold text-white">
                Running sessions
              </h2>
              <SessionList sessions={running} action="Resume" />
            </section>
          )}

          <section aria-labelledby="problems-heading">
            <h2 id="problems-heading" className="mb-3 text-sm font-semibold text-white">
              Problems
            </h2>
            {problems.isPending && <p className="text-sm text-ide-muted">Loading problems…</p>}
            {problems.error && (
              <p className="text-sm text-red-400">
                Could not load problems: {errorText(problems.error)}
              </p>
            )}
            {problems.data?.problems.length === 0 && (
              <p className="text-sm text-ide-muted">No problems yet.</p>
            )}
            {start.error && (
              <p role="alert" className="mb-3 rounded bg-red-950 px-3 py-2 text-sm text-red-300">
                Could not start the session: {errorText(start.error)}
              </p>
            )}
            <ul className="grid grid-cols-2 gap-4">
              {problems.data?.problems.map((p) => {
                const starting = start.isPending && start.variables === p.id;
                return (
                  <li
                    key={p.id}
                    className="flex flex-col rounded-md border border-ide-border bg-ide-panel p-4"
                    data-testid="problem-card"
                  >
                    <div className="mb-2 flex items-start gap-2">
                      <h3 className="flex-1 text-base font-semibold text-white">{p.title}</h3>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[11px] uppercase ${DIFFICULTY_CLASS[p.difficulty]}`}
                      >
                        {p.difficulty}
                      </span>
                    </div>
                    <p className="mb-3 text-xs text-ide-muted">
                      {p.language} · {p.durationMinutes} min · agent: {p.agent.mode}
                      {p.source === 'generated' ? ' · generated' : ''}
                    </p>
                    {p.companyContext && (
                      <p className="mb-3 text-sm text-ide-text">{p.companyContext}</p>
                    )}
                    <div className="mt-auto flex justify-end">
                      <button
                        type="button"
                        disabled={start.isPending}
                        onClick={() => start.mutate(p.id)}
                        className="rounded bg-ide-accent px-3 py-1 text-xs font-medium text-white hover:brightness-110 disabled:opacity-50"
                      >
                        {starting ? 'Starting container…' : 'Start session'}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>

          {recent.length > 0 && (
            <section aria-labelledby="recent-heading">
              <h2 id="recent-heading" className="mb-3 text-sm font-semibold text-white">
                Recent sessions
              </h2>
              <SessionList sessions={recent} />
            </section>
          )}
        </div>
      </main>
    </div>
  );
}

function SessionList({ sessions, action }: { sessions: SessionInfo[]; action?: string }) {
  return (
    <ul className="divide-y divide-ide-border rounded-md border border-ide-border bg-ide-panel">
      {sessions.map((s) => (
        <li key={s.id} className="flex items-center gap-3 px-4 py-2 text-sm">
          <span className="flex-1 text-ide-text">{s.problem?.title ?? s.problemId}</span>
          <span className="text-xs text-ide-muted">
            {new Date(s.createdAt).toLocaleString()}
            {s.endReason ? ` · ended (${s.endReason})` : ''}
          </span>
          {s.debrief?.available && s.debrief.overallScore !== undefined && (
            <span className="rounded bg-green-900 px-2 py-0.5 text-xs font-semibold text-green-200">
              {s.debrief.overallScore}/5
            </span>
          )}
          {s.debrief?.available && (
            <button
              type="button"
              onClick={() => navigate(`/report/${s.id}`)}
              className="rounded bg-ide-border px-2 py-0.5 text-xs text-white hover:brightness-125"
            >
              Report
            </button>
          )}
          {action && (
            <button
              type="button"
              onClick={() => navigate(`/session/${s.id}`)}
              className="rounded bg-ide-border px-2 py-0.5 text-xs text-white hover:brightness-125"
            >
              {action}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
