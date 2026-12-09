import {
  GenerateEvent,
  GenerateJobResponse,
  type Difficulty,
  type GenerateRequest,
  type GeneratorLanguage,
} from '@mock-coding/shared';
import { useEffect, useReducer, useState, type FormEvent } from 'react';
import { emptyProgress, reduceProgress, STEP_LABELS, type ProgressState } from './progress';

type Action = { type: 'reset' } | { type: 'event'; event: GenerateEvent };

function reducer(state: ProgressState, action: Action): ProgressState {
  return action.type === 'reset' ? emptyProgress : reduceProgress(state, action.event);
}

const input =
  'w-full rounded border border-ide-border bg-ide-bg px-2 py-1.5 text-sm text-ide-text outline-none focus:border-ide-accent';
const label = 'mb-1 block text-xs font-semibold uppercase tracking-wider text-ide-muted';

function jobFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const id = new URLSearchParams(window.location.search).get('job');
  return id && /^[a-f0-9]{16}$/.test(id) ? id : null;
}

const ICON = { started: '…', done: '✔', failed: '✘' } as const;
const ICON_COLOR = {
  started: 'text-amber-400',
  done: 'text-emerald-400',
  failed: 'text-red-400',
} as const;

/**
 * Problem generator form (SPEC §8). Shows only the spoiler-free progress stream: steps, offer
 * analysis, validation checks + calibration flags. Never bugs, tests or solution.
 */
export function GeneratePage() {
  const [source, setSource] = useState<'url' | 'text'>('url');
  const [offerUrl, setOfferUrl] = useState('');
  const [offerText, setOfferText] = useState('');
  const [language, setLanguage] = useState<'' | GeneratorLanguage>('');
  const [difficulty, setDifficulty] = useState<'' | Difficulty>('');
  const [duration, setDuration] = useState('');
  // `/generate?job=<id>` resumes a job after a reload.
  const [jobId, setJobId] = useState<string | null>(jobFromUrl);
  const [running, setRunning] = useState(() => jobFromUrl() !== null);
  const [formError, setFormError] = useState<string | null>(null);
  const [progress, dispatch] = useReducer(reducer, emptyProgress);

  // Follow the job's event stream (replay + live) while a job is selected.
  useEffect(() => {
    if (!jobId) return;
    const es = new EventSource(`/api/generate/jobs/${jobId}/events`);
    es.onmessage = (msg) => {
      const parsed = GenerateEvent.safeParse(JSON.parse(msg.data as string));
      if (parsed.success) dispatch({ type: 'event', event: parsed.data });
    };
    es.addEventListener('end', () => {
      es.close();
      setRunning(false);
    });
    es.onerror = () => {
      // EventSource reconnects by itself; CLOSED means the job is gone (e.g. server restart).
      if (es.readyState === EventSource.CLOSED) setRunning(false);
    };
    return () => es.close();
  }, [jobId]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const body: GenerateRequest = {
      ...(source === 'url' ? { offerUrl: offerUrl.trim() } : { offerText: offerText.trim() }),
      ...(language ? { language } : {}),
      ...(difficulty ? { difficulty } : {}),
      ...(duration ? { durationMinutes: Number(duration) } : {}),
    };
    const res = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      setFormError(err.error ?? `HTTP ${res.status}`);
      return;
    }
    const { job } = GenerateJobResponse.parse(await res.json());
    dispatch({ type: 'reset' });
    setRunning(true);
    setJobId(job.id);
    window.history.replaceState(null, '', `/generate?job=${job.id}`);
  };

  const cancel = async () => {
    if (jobId) await fetch(`/api/generate/jobs/${jobId}/cancel`, { method: 'POST' });
  };

  const lastValidation = progress.validations.at(-1);

  return (
    <div className="h-full overflow-auto">
      <header className="flex h-10 items-center gap-4 border-b border-ide-border bg-ide-bar px-4">
        <a href="/" className="text-sm font-semibold text-white hover:underline">
          mock-coding
        </a>
        <span className="text-ide-muted">·</span>
        <h1 className="text-sm text-ide-text">Generate a problem from a job offer</h1>
      </header>

      <main className="mx-auto grid max-w-6xl grid-cols-[minmax(0,5fr)_minmax(0,6fr)] gap-6 p-6">
        <form onSubmit={(e) => void submit(e)} className="space-y-4" aria-label="Generate problem">
          <div className="flex gap-2" role="radiogroup" aria-label="Offer source">
            {(['url', 'text'] as const).map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={source === s}
                onClick={() => setSource(s)}
                className={`rounded px-3 py-1 text-xs font-medium ${source === s ? 'bg-ide-accent text-white' : 'bg-ide-panel hover:bg-ide-border'}`}
              >
                {s === 'url' ? 'Offer URL' : 'Paste text'}
              </button>
            ))}
          </div>

          {source === 'url' ? (
            <div>
              <label htmlFor="offer-url" className={label}>
                Job offer URL
              </label>
              <input
                id="offer-url"
                type="url"
                required
                placeholder="https://jobs.example.com/…"
                value={offerUrl}
                onChange={(e) => setOfferUrl(e.target.value)}
                className={input}
              />
            </div>
          ) : (
            <div>
              <label htmlFor="offer-text" className={label}>
                Job offer text
              </label>
              <textarea
                id="offer-text"
                required
                minLength={50}
                rows={14}
                value={offerText}
                onChange={(e) => setOfferText(e.target.value)}
                className={`${input} font-mono text-xs`}
              />
            </div>
          )}

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label htmlFor="language" className={label}>
                Language
              </label>
              <select
                id="language"
                value={language}
                onChange={(e) => setLanguage(e.target.value as '' | GeneratorLanguage)}
                className={input}
              >
                <option value="">From the offer</option>
                <option value="typescript">TypeScript</option>
                <option value="python">Python</option>
              </select>
            </div>
            <div>
              <label htmlFor="difficulty" className={label}>
                Difficulty
              </label>
              <select
                id="difficulty"
                value={difficulty}
                onChange={(e) => setDifficulty(e.target.value as '' | Difficulty)}
                className={input}
              >
                <option value="">From seniority</option>
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </select>
            </div>
            <div>
              <label htmlFor="duration" className={label}>
                Minutes
              </label>
              <input
                id="duration"
                type="number"
                min={20}
                max={120}
                placeholder="50"
                value={duration}
                onChange={(e) => setDuration(e.target.value)}
                className={input}
              />
            </div>
          </div>

          {formError && (
            <p role="alert" className="text-sm text-red-400">
              {formError}
            </p>
          )}

          <div className="flex gap-2">
            <button
              type="submit"
              disabled={running}
              className="rounded bg-ide-accent px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700 disabled:opacity-50"
            >
              {running ? 'Generating…' : 'Generate'}
            </button>
            {running && (
              <button
                type="button"
                onClick={() => void cancel()}
                className="rounded bg-ide-panel px-4 py-1.5 text-sm hover:bg-ide-border"
              >
                Cancel
              </button>
            )}
          </div>
          <p className="text-xs text-ide-muted">
            Takes 20–60 min on the Pi (several model calls, then Docker validation and up to 4
            repair rounds). The progress below never shows bugs, tests or the solution.
          </p>
        </form>

        <section aria-label="Progress" className="space-y-4 text-sm">
          {progress.offer && (
            <div
              className="rounded border border-ide-border bg-ide-panel p-3"
              data-testid="offer-summary"
            >
              <div className="font-semibold text-white">{progress.offer.company}</div>
              <div className="text-ide-muted">{progress.offer.product}</div>
              <div className="mt-2 text-xs">
                <span className="text-ide-muted">Stack:</span> {progress.offer.stack.join(', ')} ·{' '}
                <span className="text-ide-muted">Seniority:</span> {progress.offer.seniority}
              </div>
              <div className="text-xs">
                <span className="text-ide-muted">Domain:</span> {progress.offer.domain} ·{' '}
                <span className="text-ide-muted">Language:</span> {progress.offer.language}
              </div>
            </div>
          )}

          {progress.steps.length > 0 && (
            <ol className="space-y-1" data-testid="steps">
              {progress.steps.map((s) => (
                <li key={s.key} className="flex gap-2">
                  <span className={`w-4 ${ICON_COLOR[s.status]}`}>{ICON[s.status]}</span>
                  <span>
                    {STEP_LABELS[s.step]}
                    {s.round ? <span className="text-ide-muted"> (round {s.round})</span> : null}
                    {s.message ? <span className="text-ide-muted"> — {s.message}</span> : null}
                  </span>
                </li>
              ))}
            </ol>
          )}

          {lastValidation && (
            <div
              className="rounded border border-ide-border bg-ide-panel p-3"
              data-testid="validation"
            >
              <div className="mb-1 font-semibold">
                Validation round {lastValidation.round}/{lastValidation.maxRounds}:{' '}
                {lastValidation.valid ? (
                  <span className="text-emerald-400">valid</span>
                ) : (
                  <span className="text-red-400">not valid yet</span>
                )}
              </div>
              <ul className="text-xs">
                {lastValidation.checks.map((c) => (
                  <li key={c.name}>
                    <span className={c.ok ? 'text-emerald-400' : 'text-red-400'}>
                      {c.ok ? '✔' : '✘'}
                    </span>{' '}
                    {c.name}
                  </li>
                ))}
              </ul>
              <div className="mt-2 text-xs text-ide-muted">
                Size: {lastValidation.calibration.files} files
                {lastValidation.calibration.filesInRange ? '' : ' (outside 10–25)'},{' '}
                {lastValidation.calibration.loc} LOC
                {lastValidation.calibration.locInRange ? '' : ' (outside 500–1500)'} · bugs{' '}
                {lastValidation.calibration.bugsOk ? 'ok' : 'off target'} · feature{' '}
                {lastValidation.calibration.featureOk ? 'ok' : 'missing'}
              </div>
            </div>
          )}

          {progress.done && (
            <div
              role="status"
              className={`rounded border p-3 ${progress.done.valid ? 'border-emerald-700' : 'border-red-700'}`}
            >
              <div className="font-semibold text-white">{progress.done.title}</div>
              <div className="text-xs">
                {progress.done.language} ·{' '}
                {progress.done.valid
                  ? `valid after ${progress.done.rounds} round(s), saved as ${progress.done.problemId}`
                  : `still invalid after ${progress.done.rounds} round(s) — not saved`}
              </div>
            </div>
          )}
          {progress.error && (
            <p role="alert" className="text-red-400">
              {progress.error}
            </p>
          )}
        </section>
      </main>
    </div>
  );
}
