import type { SessionInfo } from '@codespar/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { AppShell, Link, SectionHeader } from '../components/AppShell';
import { ui } from '../components/buttonStyles';
import { StableLabel } from '../components/StableLabel';
import { saveOfferDraft } from '../generate/offerDraft';
import { api } from '../lib/api';
import { navigate } from '../lib/router';
import { DIFFICULTY_TONE, scoreTone } from '../lib/score';

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

const formatDate = (iso: string) => {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** Problem picker (PublicProblem only), quick generator entry, running/recent sessions. */
export function HomePage() {
  const queryClient = useQueryClient();
  const problems = useQuery({ queryKey: ['problems'], queryFn: api.problems });
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: api.sessions });
  const [offer, setOffer] = useState('');

  const start = useMutation({
    mutationFn: (problemId: string) => api.createSession(problemId),
    onSuccess: (res) => {
      queryClient.setQueryData(['session', res.session.id], res);
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
      navigate(`/session/${res.session.id}`);
    },
  });

  const running = sessions.data?.sessions.filter((s) => s.status === 'running') ?? [];
  const recent = sessions.data?.sessions.filter((s) => s.status === 'ended').slice(0, 5) ?? [];

  const generate = (e: FormEvent) => {
    e.preventDefault();
    if (offer.trim()) saveOfferDraft(offer);
    navigate('/generate');
  };

  return (
    <AppShell
      section="problems"
      crumb="problems"
      actions={
        <Link to="/generate" className={`${ui.primary} hover:no-underline`}>
          New problem
        </Link>
      }
    >
      <main className="flex max-w-[960px] flex-col gap-10 px-10 pt-8 pb-12">
        <section className="flex flex-col gap-2.5">
          <label htmlFor="quick-offer" className="font-medium text-white">
            Generate a problem from a job offer
          </label>
          <form onSubmit={generate} className="flex gap-2">
            <input
              id="quick-offer"
              value={offer}
              onChange={(e) => setOffer(e.target.value)}
              placeholder="Paste an offer URL or its text"
              className={`${ui.field} h-9 min-w-0 flex-1 px-2.5 font-mono text-xs`}
            />
            <button type="submit" className={`${ui.primary} h-9 px-4`}>
              Generate
            </button>
          </form>
          <span className="text-xs text-ide-muted">
            Stack and level are read from the offer. You can adjust them on the next screen.
          </span>
        </section>

        {running.length > 0 && (
          <section aria-labelledby="running-heading" className="flex flex-col">
            <SectionHeader id="running-heading" title="Running sessions" count={running.length} />
            {running.map((s) => (
              <div
                key={s.id}
                className="flex items-center gap-6 border-b border-ide-border px-2 py-3 hover:bg-ide-hover"
              >
                <span className="min-w-0 flex-1 truncate font-medium text-white">
                  {s.problem?.title ?? s.problemId}
                </span>
                <span className="font-mono text-xs text-ide-muted">
                  started {formatDate(s.createdAt)}
                </span>
                <button
                  type="button"
                  className={ui.primary}
                  onClick={() => navigate(`/session/${s.id}`)}
                >
                  Resume
                </button>
              </div>
            ))}
          </section>
        )}

        <section aria-labelledby="problems-heading" className="flex flex-col">
          <SectionHeader
            id="problems-heading"
            as="h1"
            title="Problems"
            count={problems.data?.problems.length}
          />
          {problems.isPending && <p className="px-2 py-3 text-ide-muted">Loading problems…</p>}
          {problems.error && (
            <p className="px-2 py-3 text-ide-error">
              Could not load problems: {errorText(problems.error)}
            </p>
          )}
          {problems.data?.problems.length === 0 && (
            <p className="px-2 py-3 text-ide-muted">
              No problems yet.{' '}
              <Link to="/generate" className={ui.link}>
                Generate one
              </Link>{' '}
              from a job offer.
            </p>
          )}
          {start.error && (
            <p
              role="alert"
              className="mt-2 border-l-2 border-ide-error bg-ide-panel px-3 py-2 text-ide-error"
            >
              Could not start the session: {errorText(start.error)}
            </p>
          )}
          <ul>
            {problems.data?.problems.map((p) => {
              const starting = start.isPending && start.variables === p.id;
              return (
                <li
                  key={p.id}
                  data-testid="problem-card"
                  className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-ide-border px-2 py-3.5 hover:bg-ide-hover"
                >
                  <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-1">
                    <span className="text-sm font-medium text-white">{p.title}</span>
                    <span className="truncate text-ide-muted" title={p.companyContext}>
                      {p.companyContext ??
                        (p.source === 'generated' ? 'generated from a job offer' : 'curated')}
                    </span>
                  </div>
                  <div className="flex gap-4 font-mono text-xs text-[#b5b5b5]">
                    <span className="w-20">{p.language}</span>
                    <span className={`w-14 ${DIFFICULTY_TONE[p.difficulty]}`}>{p.difficulty}</span>
                    <span className="w-12">{p.durationMinutes}m</span>
                  </div>
                  <button
                    type="button"
                    disabled={start.isPending}
                    onClick={() => start.mutate(p.id)}
                    className={`${ui.secondary} w-36`}
                  >
                    <StableLabel
                      label={starting ? 'Starting…' : 'Start session'}
                      labels={['Start session', 'Starting…']}
                    />
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        {recent.length > 0 && (
          <section aria-labelledby="recent-heading" className="flex flex-col">
            <SectionHeader id="recent-heading" title="Recent sessions">
              <Link to="/history" className={`${ui.link} text-xs`}>
                Show all
              </Link>
            </SectionHeader>
            <RecentTable sessions={recent} />
          </section>
        )}
      </main>
    </AppShell>
  );
}

type AxisKey = keyof NonNullable<NonNullable<SessionInfo['debrief']>['axes']>;

const AXES: { key: AxisKey; short: string; title: string }[] = [
  { key: 'understanding', short: 'Und.', title: 'Understanding' },
  { key: 'debugging', short: 'Dbg.', title: 'Debugging' },
  { key: 'agent_usage', short: 'Agent', title: 'Agent usage' },
];

function RecentTable({ sessions }: { sessions: SessionInfo[] }) {
  const num = 'px-2 py-2.5 text-right font-mono text-xs';
  return (
    <table className="w-full border-collapse">
      <thead>
        <tr className="text-left text-[11px] text-[#8b8b8b]">
          <th className="px-2 py-2.5 font-medium">Problem</th>
          <th className="px-2 py-2.5 font-medium">Date</th>
          {AXES.map((a) => (
            <th key={a.key} title={a.title} className="px-2 py-2.5 text-right font-medium">
              {a.short}
            </th>
          ))}
          <th className="px-2 py-2.5 text-right font-medium">Score</th>
          <th className="px-2 py-2.5" />
        </tr>
      </thead>
      <tbody>
        {sessions.map((s) => {
          const d = s.debrief?.available ? s.debrief : undefined;
          return (
            <tr key={s.id} className="border-t border-ide-border hover:bg-ide-hover">
              <td className="px-2 py-2.5 text-white">{s.problem?.title ?? s.problemId}</td>
              <td className="px-2 py-2.5 font-mono text-xs text-ide-muted">
                {formatDate(s.endedAt ?? s.createdAt)}
              </td>
              {AXES.map((a) => (
                <td key={a.key} className={num}>
                  {d?.axes?.[a.key] ?? '–'}
                </td>
              ))}
              <td
                className={`${num} font-semibold ${d?.overallScore !== undefined ? scoreTone(d.overallScore) : 'text-ide-muted'}`}
              >
                {d?.overallScore !== undefined ? `${d.overallScore}/5` : '–'}
              </td>
              <td className="px-2 py-2.5 text-right">
                {d ? (
                  <Link to={`/report/${s.id}`} className={ui.link}>
                    Report
                  </Link>
                ) : (
                  <span className="text-xs text-ide-faint" title={s.debrief?.error}>
                    {s.endReason ? `ended (${s.endReason})` : 'no report'}
                  </span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
