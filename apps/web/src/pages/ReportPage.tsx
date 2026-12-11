import type { DebriefReport, PublicBugFinding, PublicDebriefReport } from '@mock-coding/shared';
import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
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
  /**
   * The full report (detailed justifications, bug ids/locations/evidence, feature summary +
   * acceptance, coach timeline, improvements, graded output, solution, notes) is rendered only in
   * the dedicated panel BELOW the toggle. Nothing above the toggle changes on reveal/hide, so the
   * page never shifts under the candidate (the old in-place swap pushed the toggle down).
   */
  const full: DebriefReport | undefined = reveal ? fullQuery.data : undefined;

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
              <Scores data={publicReport.scores} />
              <Bugs bugs={publicReport.bugs} />
              <Feature
                status={publicReport.feature.status}
                summary={publicReport.feature.summary}
              />
              <Tests data={publicReport.tests} />
              <Timeline data={publicReport.timeline} />
              <Improvements data={publicReport.improvements} />
              <RevealToggle
                reveal={reveal}
                onToggle={() => setReveal((value) => !value)}
                loading={Boolean(reveal && !fullQuery.data && !fullQuery.error)}
                error={reveal ? fullQuery.error : null}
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

/** Shown on a card whose spoiler-free justification was withheld by the server's screen. */
const NO_PUBLIC_JUSTIFICATION =
  'No spoiler-free justification for this score. The detailed one may mention the hidden bugs, so it is under “Show solution”.';
/** Shown once when no score has one (reports written before spoiler-free justifications). */
const NO_PUBLIC_JUSTIFICATIONS =
  'This report predates spoiler-free justifications. The coach’s detailed justifications may mention the hidden bugs, so they are under “Show solution”.';

function Scores({ data }: { data: PublicDebriefReport['scores'] }) {
  if (!data?.length) return null;
  // Reports written before spoiler-free justifications existed have none at all: one note for
  // the section instead of the same line on every card.
  const noneShared = data.every((score) => !score.justification);
  return (
    <section
      aria-labelledby="scores-heading"
      className="rounded-md border border-ide-border bg-ide-panel p-5"
    >
      <h2 id="scores-heading" className="mb-3 text-sm font-semibold text-white">
        Rubric scores
      </h2>
      {noneShared && <p className="mb-3 text-xs text-ide-muted">{NO_PUBLIC_JUSTIFICATIONS}</p>}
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
            {!noneShared && (
              <p className="mt-2 text-xs text-ide-text">
                {score.justification ?? (
                  <span className="text-ide-muted">{NO_PUBLIC_JUSTIFICATION}</span>
                )}
              </p>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

function Bugs({ bugs }: { bugs: PublicBugFinding[] }) {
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
              <span className="text-sm text-white">Bug {index + 1}</span>
              <span className={pill(bug.status)}>{bug.status.replace('_', ' ')}</span>
            </div>
            <p className="mt-2 text-sm text-ide-text">
              {bug.evidence ?? (
                <span className="text-ide-muted">
                  Which bug it is and the coach’s evidence are under “Show solution”.
                </span>
              )}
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
        {summary ?? (
          <span className="text-ide-muted">
            The coach’s summary refers to the hidden acceptance criteria, so it is under “Show
            solution”.
          </span>
        )}
      </p>
    </section>
  );
}

function Tests({ data }: { data: PublicDebriefReport['tests'] }) {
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
        <TestCard title="Graded (hidden tests)" test={data.graded} />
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
}: {
  title: string;
  test:
    PublicDebriefReport['tests']['visible'] | NonNullable<PublicDebriefReport['tests']['graded']>;
}) {
  if (!test)
    return (
      <div className="rounded border border-ide-border bg-ide-bar p-3 text-sm text-ide-muted">
        {title}: not run
      </div>
    );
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
      {output !== undefined ? (
        <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs text-ide-text">
          {output || '(no output)'}
        </pre>
      ) : (
        <p className="mt-2 text-xs text-amber-300">
          The output includes the hidden tests, so it is under “Show solution”.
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
        The coach’s three improvements for next time can mention the hidden bugs, so they are under
        “Show solution”.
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
  error,
}: {
  reveal: boolean;
  onToggle: () => void;
  loading: boolean;
  error: unknown;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const toggle = () => {
    const hiding = reveal;
    onToggle();
    // Hiding removes the panel below the button; if the user had scrolled into it, keep the
    // button in view instead of leaving them past the end of the page.
    if (hiding) requestAnimationFrame(() => ref.current?.scrollIntoView?.({ block: 'nearest' }));
  };
  return (
    <div>
      <button
        ref={ref}
        type="button"
        aria-expanded={reveal}
        aria-controls="report-reveal"
        onClick={toggle}
        className="rounded border border-ide-border bg-ide-panel px-3 py-2 text-sm text-white hover:brightness-125"
      >
        {reveal ? 'Hide solution' : 'Show solution'}
      </button>
      {!reveal && (
        <span className="ml-3 text-xs text-ide-muted">
          Opens below: bug details, detailed justifications, hidden test output, solution and notes.
        </span>
      )}
      {loading && <p className="mt-2 text-xs text-ide-muted">Loading the full report…</p>}
      {Boolean(error) && (
        <p role="alert" className="mt-2 text-sm text-red-400">
          Could not load the full report: {errorText(error)}
        </p>
      )}
    </div>
  );
}

const revealCard = 'rounded border border-ide-border bg-ide-bar p-3';
const revealLabel = 'mb-2 text-xs uppercase tracking-wide text-ide-muted';

/**
 * The full report, rendered in one dedicated panel below the toggle (so revealing never moves
 * what is above it). Shows everything the public projection withholds.
 */
function RevealContent({ report }: { report: DebriefReport }) {
  const gradedOutput = report.tests.graded?.outputTail;
  return (
    <section
      id="report-reveal"
      aria-labelledby="reveal-heading"
      className="space-y-5 rounded-md border border-amber-800 bg-amber-950/30 p-5"
    >
      <h2 id="reveal-heading" className="text-sm font-semibold text-amber-200">
        Solution and coach details (revealed)
      </h2>
      {report.scores?.length ? (
        <div className={revealCard}>
          <p className={revealLabel}>Detailed justifications</p>
          <ul className="space-y-2 text-xs text-ide-text">
            {report.scores.map((score) => (
              <li key={score.axis}>
                <span className="text-white">
                  {AXIS_LABELS[score.axis] ?? score.axis} ({score.score}/5)
                </span>{' '}
                — {score.justification}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className={revealCard}>
          <p className={revealLabel}>Bug findings</p>
          <ul className="space-y-2 text-xs text-ide-text">
            {report.bugs.map((bug, index) => (
              <li key={index}>
                <span className="text-white">Bug {index + 1}</span>{' '}
                <span className="font-mono text-white">{bug.id}</span> — {bug.location}:{' '}
                {bug.evidence}
              </li>
            ))}
          </ul>
        </div>
        <div className={revealCard}>
          <p className={revealLabel}>Feature</p>
          <p className="text-xs text-ide-text">{report.feature.summary}</p>
          {report.feature.acceptance?.length ? (
            <>
              <p className={`${revealLabel} mt-3`}>Acceptance criteria</p>
              <ul className="list-decimal space-y-1 pl-4 text-xs text-ide-text">
                {report.feature.acceptance.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
        <div className={revealCard}>
          <p className={revealLabel}>Coach timeline</p>
          <ol className="list-decimal space-y-1 pl-4 text-xs text-ide-text">
            {report.timeline.map((entry, index) => (
              <li key={index}>{entry}</li>
            ))}
          </ol>
        </div>
        <div className={revealCard}>
          <p className={revealLabel}>Improvements for next time</p>
          <ol className="list-decimal space-y-1 pl-4 text-xs text-ide-text">
            {(report.improvements ?? []).map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ol>
        </div>
      </div>
      {gradedOutput !== undefined && (
        <div>
          <p className="mb-1 text-xs uppercase tracking-wide text-ide-muted">
            Graded run output (with hidden tests)
          </p>
          <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded border border-ide-border bg-ide-panel p-3 text-xs text-ide-text">
            {gradedOutput || '(no output)'}
          </pre>
        </div>
      )}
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
