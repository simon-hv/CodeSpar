import type {
  BugFinding,
  DebriefReport,
  PublicBugFinding,
  PublicDebriefReport,
} from '@mock-coding/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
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

const STATUS_PILL: Record<string, string> = {
  fixed: 'bg-green-900 text-green-200',
  partial: 'bg-amber-900 text-amber-200',
  not_fixed: 'bg-red-900 text-red-200',
  implemented: 'bg-green-900 text-green-200',
  partially_implemented: 'bg-amber-900 text-amber-200',
  not_implemented: 'bg-red-900 text-red-200',
  not_applicable: 'bg-ide-border text-white',
};

const pill = (status: string) =>
  `rounded px-1.5 py-0.5 text-[11px] uppercase ${STATUS_PILL[status] ?? 'bg-ide-border text-white'}`;

const scorePill = (score: number) =>
  `rounded px-1.5 py-0.5 text-[11px] font-semibold ${score >= 4 ? 'bg-green-900 text-green-200' : score === 3 ? 'bg-amber-900 text-amber-200' : 'bg-red-900 text-red-200'}`;

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** SPEC §7 report page: public projection by default, full report behind "Show solution". */
export function ReportPage({ sessionId }: { sessionId: string }) {
  const [reveal, setReveal] = useState(false);
  const reportQuery = useQuery({
    queryKey: ['report', sessionId],
    queryFn: () => api.report(sessionId),
  });
  const fullQuery = useQuery({
    queryKey: ['report', sessionId, 'full'],
    queryFn: () => api.reportWithSolution(sessionId),
    enabled: reveal,
  });

  if (reportQuery.error) {
    return (
      <div className="flex h-full flex-col">
        <TopBar title="Debrief" />
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm">
          <h2 className="text-lg text-white">Debrief not available</h2>
          <p className="max-w-md text-center text-ide-muted">{errorText(reportQuery.error)}</p>
          <div className="flex gap-2">
            <button
              type="button"
              className="rounded bg-ide-border px-3 py-1 text-xs text-white hover:brightness-125"
              onClick={() => navigate('/history')}
            >
              Sessions
            </button>
            <button
              type="button"
              className="rounded bg-ide-border px-3 py-1 text-xs text-white hover:brightness-125"
              onClick={() => navigate('/')}
            >
              Problems
            </button>
          </div>
        </div>
      </div>
    );
  }
  if (!reportQuery.data) return <div className="p-8 text-sm text-ide-muted">Loading debrief…</div>;

  const publicReport: PublicDebriefReport = reportQuery.data;
  const full: DebriefReport | undefined = reveal ? fullQuery.data : undefined;
  /**
   * Once the candidate reveals the report, every coach-authored field (score justifications,
   * bug evidence, feature summary, timeline, improvements) comes from the full report — the
   * public projection is redacted, so rendering it after "Show solution" would disagree with
   * `GET /api/sessions/:id/report?reveal=1`.
   */
  const coach = full && full.status === 'complete' ? full : undefined;

  return (
    <div className="flex h-full flex-col">
      <TopBar title="Debrief" />
      <header className="flex flex-wrap items-center gap-3 border-b border-ide-border bg-ide-bar px-6 py-3">
        <button
          type="button"
          className="text-xs text-ide-muted hover:text-white"
          onClick={() => navigate('/history')}
        >
          ← Sessions
        </button>
        <button
          type="button"
          className="text-xs text-ide-muted hover:text-white"
          onClick={() => navigate('/')}
        >
          ← Problems
        </button>
        <h1 className="flex-1 text-sm font-semibold text-white">{publicReport.problemTitle}</h1>
        <span className="text-xs text-ide-muted">
          {publicReport.status === 'unavailable'
            ? 'No report'
            : `Overall ${publicReport.overallScore ?? '–'}/5`}
        </span>
      </header>

      <main className="flex-1 overflow-auto">
        <div className="mx-auto max-w-4xl space-y-5 px-6 py-6">
          {publicReport.status === 'unavailable' ? (
            <Unavailable data={publicReport} />
          ) : (
            <>
              <Summary data={publicReport} />
              <Scores data={coach?.scores ?? publicReport.scores} />
              <Bugs bugs={publicReport.bugs} fullBugs={coach?.bugs} />
              <Feature
                status={publicReport.feature.status}
                summary={coach?.feature.summary ?? publicReport.feature.summary}
              />
              <Tests data={publicReport.tests} gradedOutput={coach?.tests.graded?.outputTail} />
              <Timeline data={coach?.timeline ?? publicReport.timeline} />
              <Improvements data={coach?.improvements ?? publicReport.improvements} />
              <RevealToggle
                reveal={reveal}
                onToggle={() => setReveal((value) => !value)}
                loading={Boolean(reveal && !fullQuery.data)}
                failed={Boolean(reveal && fullQuery.error)}
              />
              {full && <RevealContent report={full} />}
            </>
          )}
        </div>
      </main>
    </div>
  );
}

function Summary({ data }: { data: PublicDebriefReport }) {
  return (
    <section className="rounded-md border border-ide-border bg-ide-panel p-5">
      <div className="flex flex-wrap items-center gap-4">
        <div>
          <p className="text-xs uppercase tracking-wide text-ide-muted">Overall</p>
          <p className="text-3xl font-semibold text-white">{data.overallScore ?? '–'}/5</p>
        </div>
        <div className="text-sm text-ide-text">
          {data.scores?.length ?? 0} rubric axes weighted by the problem manifest ·{' '}
          {new Date(data.endedAt).toLocaleString()}
        </div>
      </div>
      <div className="mt-4 h-2 overflow-hidden rounded-full bg-ide-bar">
        <div
          className="h-full rounded-full bg-ide-accent"
          style={{ width: `${Math.round(((data.overallScore ?? 0) / 5) * 100)}%` }}
        />
      </div>
    </section>
  );
}

type AxisScores = NonNullable<PublicDebriefReport['scores']> | NonNullable<DebriefReport['scores']>;

function Scores({ data }: { data: AxisScores | undefined }) {
  if (!data?.length) return null;
  return (
    <section
      aria-labelledby="scores-heading"
      className="rounded-md border border-ide-border bg-ide-panel p-5"
    >
      <h2 id="scores-heading" className="mb-3 text-sm font-semibold text-white">
        Rubric scores
      </h2>
      <div className="grid gap-3 sm:grid-cols-2">
        {data.map((score) => (
          <div key={score.axis} className="rounded border border-ide-border bg-ide-bar p-3">
            <div className="flex items-center gap-2">
              <span className="flex-1 text-sm font-medium text-white">
                {AXIS_LABELS[score.axis] ?? score.axis}
              </span>
              <span className={scorePill(score.score)}>{score.score}/5</span>
              <span className="text-xs text-ide-muted">{Math.round(score.weight * 100)}%</span>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ide-panel">
              <div
                className="h-full rounded-full bg-ide-accent"
                style={{ width: `${(score.score / 5) * 100}%` }}
              />
            </div>
            <p className="mt-2 text-xs text-ide-text">
              {score.justification ?? (
                <span className="text-ide-muted">
                  Justification is available after revealing the report.
                </span>
              )}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}

function Bugs({ bugs, fullBugs }: { bugs: PublicBugFinding[]; fullBugs?: BugFinding[] }) {
  return (
    <section
      aria-labelledby="bugs-heading"
      className="rounded-md border border-ide-border bg-ide-panel p-5"
    >
      <h2 id="bugs-heading" className="mb-3 text-sm font-semibold text-white">
        Bugs
      </h2>
      <ul className="space-y-3">
        {bugs.map((bug, index) => (
          <li key={index} className="rounded border border-ide-border bg-ide-bar p-3">
            <div className="flex items-center gap-2">
              <span className={pill(bug.status)}>{bug.status.replace('_', ' ')}</span>
              {fullBugs?.[index] && (
                <span className="font-mono text-xs text-ide-muted">
                  {fullBugs[index].id} · {fullBugs[index].location}
                </span>
              )}
            </div>
            <p className="mt-2 text-sm text-ide-text">
              {fullBugs?.[index]?.evidence ??
                bug.evidence ??
                'Details are available after revealing the solution.'}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Feature({
  status,
  summary,
}: {
  status: PublicDebriefReport['feature']['status'];
  summary?: string;
}) {
  return (
    <section
      aria-labelledby="feature-heading"
      className="rounded-md border border-ide-border bg-ide-panel p-5"
    >
      <h2 id="feature-heading" className="mb-3 text-sm font-semibold text-white">
        Feature
      </h2>
      <div className="flex items-center gap-2">
        <span className={pill(status)}>{status.replace('_', ' ')}</span>
      </div>
      <p className="mt-2 text-sm text-ide-text">
        {summary ?? 'The coach’s summary is available after revealing the report.'}
      </p>
    </section>
  );
}

function Tests({
  data,
  gradedOutput,
}: {
  data: PublicDebriefReport['tests'];
  gradedOutput?: string;
}) {
  return (
    <section
      aria-labelledby="tests-heading"
      className="rounded-md border border-ide-border bg-ide-panel p-5"
    >
      <h2 id="tests-heading" className="mb-3 text-sm font-semibold text-white">
        Tests
      </h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <TestCard title="Visible" test={data.visible} />
        <TestCard title="Graded (hidden tests)" test={data.graded} gradedOutput={gradedOutput} />
      </div>
      <p className="mt-3 text-xs text-ide-muted">
        Hidden tests were copied into the container only for the graded run:{' '}
        {data.hiddenTestsCopied ? 'yes, then removed' : 'no'}.
        {data.error && <> · Grading error: {data.error}</>}
      </p>
    </section>
  );
}

function TestCard({
  title,
  test,
  gradedOutput,
}: {
  title: string;
  test:
    PublicDebriefReport['tests']['visible'] | NonNullable<PublicDebriefReport['tests']['graded']>;
  gradedOutput?: string;
}) {
  if (!test)
    return (
      <div className="rounded border border-ide-border bg-ide-bar p-3 text-sm text-ide-muted">
        {title}: not run
      </div>
    );
  const isGraded = title.includes('Graded');
  const output = 'outputTail' in test ? test.outputTail : undefined;
  return (
    <div className="rounded border border-ide-border bg-ide-bar p-3">
      <div className="flex items-center gap-2">
        <span className="flex-1 text-sm font-medium text-white">{title}</span>
        <span className={scorePill(test.passed ? 5 : 1)}>{test.passed ? 'passed' : 'failed'}</span>
        <span className="text-xs text-ide-muted">
          exit {test.exitCode ?? '–'} · {Math.round(test.durationMs)} ms
        </span>
      </div>
      <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs text-ide-text">
        {gradedOutput ?? output ?? '(no output)'}
      </pre>
      {isGraded && !gradedOutput && (
        <p className="mt-2 text-xs text-amber-300">
          Hidden test output is hidden — use “Show solution” to view it.
        </p>
      )}
    </div>
  );
}

function Timeline({ data }: { data: string[] }) {
  return (
    <section
      aria-labelledby="timeline-heading"
      className="rounded-md border border-ide-border bg-ide-panel p-5"
    >
      <h2 id="timeline-heading" className="mb-3 text-sm font-semibold text-white">
        Timeline
      </h2>
      <ol className="space-y-1 text-sm text-ide-text">
        {data.map((entry, index) => (
          <li key={index} className="flex gap-2">
            <span className="text-ide-muted">{index + 1}.</span>
            <span>{entry}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Improvements({ data }: { data: string[] | undefined }) {
  if (!data?.length)
    return (
      <p className="text-xs text-ide-muted">
        The three improvements are part of the full report and appear after revealing the solution.
      </p>
    );
  return (
    <section
      aria-labelledby="improvements-heading"
      className="rounded-md border border-ide-border bg-ide-panel p-5"
    >
      <h2 id="improvements-heading" className="mb-3 text-sm font-semibold text-white">
        Improvements for next time
      </h2>
      <ol className="list-decimal space-y-1 pl-5 text-sm text-ide-text">
        {data.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ol>
    </section>
  );
}

function RevealToggle({
  reveal,
  onToggle,
  loading,
  failed,
}: {
  reveal: boolean;
  onToggle: () => void;
  loading: boolean;
  failed: boolean;
}) {
  return (
    <div>
      <button
        type="button"
        aria-expanded={reveal}
        onClick={onToggle}
        className="rounded border border-ide-border bg-ide-panel px-3 py-2 text-sm text-white hover:brightness-125"
      >
        {reveal ? 'Hide solution' : 'Show solution'}
      </button>
      {loading && <p className="mt-2 text-xs text-ide-muted">Loading the full report…</p>}
      {failed && (
        <p role="alert" className="mt-2 text-sm text-red-400">
          Could not load the full report: {errorText(failed)}
        </p>
      )}
    </div>
  );
}

function RevealContent({ report }: { report: DebriefReport }) {
  return (
    <section
      aria-labelledby="reveal-heading"
      className="space-y-5 rounded-md border border-amber-800 bg-amber-950/30 p-5"
    >
      <h2 id="reveal-heading" className="text-sm font-semibold text-amber-200">
        Solution and notes (revealed)
      </h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded border border-ide-border bg-ide-bar p-3">
          <p className="mb-2 text-xs uppercase tracking-wide text-ide-muted">Bug findings</p>
          <ul className="space-y-2 text-xs text-ide-text">
            {report.bugs.map((bug, index) => (
              <li key={index}>
                <span className="font-mono text-white">{bug.id}</span> — {bug.location}:{' '}
                {bug.evidence}
              </li>
            ))}
          </ul>
        </div>
        <div className="rounded border border-ide-border bg-ide-bar p-3">
          <p className="mb-2 text-xs uppercase tracking-wide text-ide-muted">Acceptance criteria</p>
          <ul className="list-decimal space-y-1 pl-4 text-xs text-ide-text">
            {report.feature.acceptance?.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        </div>
      </div>
      <div>
        <p className="mb-1 text-xs uppercase tracking-wide text-ide-muted">
          Reference solution (patch)
        </p>
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded border border-ide-border bg-ide-panel p-3 text-xs text-ide-text">
          {report.reveal?.solution ?? ''}
        </pre>
      </div>
      <div>
        <p className="mb-1 text-xs uppercase tracking-wide text-ide-muted">Interviewer notes</p>
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded border border-ide-border bg-ide-panel p-3 text-xs text-ide-text">
          {report.reveal?.notes ?? ''}
        </pre>
      </div>
    </section>
  );
}

function Unavailable({ data }: { data: PublicDebriefReport }) {
  return (
    <section className="rounded-md border border-red-900 bg-red-950/30 p-5">
      <h2 className="text-sm font-semibold text-red-200">The coach could not produce a report</h2>
      <p className="mt-2 text-sm text-red-200">{data.error ?? 'Unknown error.'}</p>
      <p className="mt-2 text-xs text-ide-muted">
        The session still ended, the workspace is frozen and the container is stopped. You can open
        the session to review your changes.
      </p>
    </section>
  );
}
