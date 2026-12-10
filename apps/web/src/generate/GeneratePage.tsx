import {
  GenerateEvent,
  GenerateJobResponse,
<<<<<<< HEAD
  type CompanyProfile,
=======
  GenerateJobStatus,
>>>>>>> mock-coding/t_78a72723-generate-page-survive-reload-while-a-gen
  type Difficulty,
  type GenerateJobInputs,
  type GenerateJobSummary,
  type GenerateRequest,
  type GeneratorLanguage,
} from '@mock-coding/shared';
import { useEffect, useReducer, useRef, useState, type FormEvent } from 'react';
import { AppShell, Link } from '../components/AppShell';
import { ui } from '../components/buttonStyles';
import { ProviderStatusPanel } from '../components/ProviderStatus';
import { useProviderStatus } from '../lib/providers';
import {
  describeInputs,
  fetchGenerateJobs,
  forgetStoredJob,
  readStoredJob,
  storeJob,
} from './jobStore';
import { clearOfferDraft, readOfferDraft } from './offerDraft';
import {
  currentStage,
  emptyProgress,
  formatElapsed,
  progressFraction,
  reduceProgress,
  type LogTone,
  type ProgressState,
} from './progress';

type Action = { type: 'reset' } | { type: 'event'; event: GenerateEvent };

function reducer(state: ProgressState, action: Action): ProgressState {
  return action.type === 'reset' ? emptyProgress : reduceProgress(state, action.event);
}

function jobFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const id = new URLSearchParams(window.location.search).get('job');
  return id && /^[a-f0-9]{16}$/.test(id) ? id : null;
}

/** No event or ping for this long = dead stream (server pings every 15 s). */
const STALE_MS = 40_000;

const fieldLabel = 'text-white';
const select = `${ui.field} w-full px-1.5`;

/**
 * Problem generator (SPEC §8): an editor-like offer pane + settings, then the spoiler-free
 * progress stream (steps, offer analysis, validation checks + calibration flags). Never bugs,
 * tests or solution.
 */
export function GeneratePage() {
  const [draft] = useState(readOfferDraft);
  const [source, setSource] = useState<'url' | 'text'>(draft?.source ?? 'url');
  const [offerUrl, setOfferUrl] = useState(draft?.source === 'url' ? draft.value : '');
  const [offerText, setOfferText] = useState(draft?.source === 'text' ? draft.value : '');
  const [language, setLanguage] = useState<'' | GeneratorLanguage>('');
  const [difficulty, setDifficulty] = useState<'' | Difficulty>('');
  const [duration, setDuration] = useState('');
  // Which job to follow: `/generate?job=<id>`, else the job this browser started (unless its
  // result was already shown, or the home page handed over a new offer to fill in).
  const [initial] = useState(() => {
    const fromUrl = jobFromUrl();
    if (fromUrl) return { id: fromUrl, fromStorage: false };
    const stored = draft ? null : readStoredJob();
    return stored && !stored.seen ? { id: stored.id, fromStorage: true } : null;
  });
  const [jobId, setJobId] = useState<string | null>(initial?.id ?? null);
  const fromStorage = useRef(initial?.fromStorage ?? false);
  const [job, setJob] = useState<GenerateJobSummary | null>(null);
  const [running, setRunning] = useState(initial !== null);
  /** The server no longer knows the job (restarted: jobs live in memory). */
  const [gone, setGone] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [progress, dispatch] = useReducer(reducer, emptyProgress);
  // Generation runs on the configured provider: block it up front when that can't work.
  const providerStatus = useProviderStatus();
  const providerReady = providerStatus.data?.ready === true;

  // The draft was consumed by the initial state; drop it so a reload starts clean.
  useEffect(() => clearOfferDraft(), []);

  const follow = (id: string) => {
    window.history.replaceState(null, '', `/generate?job=${id}`);
    setJobId(id);
    setRunning(true);
  };

  // Nothing to follow: still pick up a generation running on the server (other tab, lost
  // localStorage…), unless the user came with an offer to submit.
  useEffect(() => {
    if (initial || draft) return;
    let stopped = false;
    void fetchGenerateJobs()
      .then(({ jobs }) => {
        const live = jobs.find((j) => j.status === 'running');
        if (live && !stopped) follow(live.id);
      })
      .catch(() => undefined);
    return () => {
      stopped = true;
    };
  }, [initial, draft]);

  // Follow the job: load its header, then its event stream (replay + live). EventSource
  // resumes by itself after a blip (`Last-Event-ID`: no duplicates); when it gives up we
  // re-check the job: 404 = gone, network error = retry, else reconnect with a full replay.
  useEffect(() => {
    if (!jobId) return;
    let stopped = false;
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let watchdog: ReturnType<typeof setInterval> | undefined;
    const load = async () => {
      const res = await fetch(`/api/generate/jobs/${jobId}`).catch(() => null);
      if (stopped) return;
      if (res?.status === 404) {
        forgetStoredJob(jobId);
        setRunning(false);
        if (fromStorage.current) {
          // A stale id from a previous visit: just show the form.
          window.history.replaceState(null, '', '/generate');
          setJobId(null);
        } else {
          setGone(true);
        }
        return;
      }
      if (!res?.ok) {
        retry = setTimeout(() => void load(), 3000);
        return;
      }
      const loaded = GenerateJobResponse.parse(await res.json()).job;
      if (stopped) return;
      fromStorage.current = false;
      if (jobFromUrl() !== loaded.id) {
        window.history.replaceState(null, '', `/generate?job=${loaded.id}`);
      }
      setJob(loaded);
      setRunning(loaded.status === 'running');
      if (readStoredJob()?.id !== loaded.id) storeJob({ id: loaded.id, seen: false });
      connect();
    };
    const connect = () => {
      dispatch({ type: 'reset' });
      const source = new EventSource(`/api/generate/jobs/${jobId}/events`);
      es = source;
      let lastSeen = Date.now();
      const alive = () => (lastSeen = Date.now());
      // The server pings every 15 s. Silence = a dead connection a proxy kept open (the dev
      // proxy does that when the server restarts): drop it and re-check the job.
      clearInterval(watchdog);
      watchdog = setInterval(() => {
        if (source.readyState === EventSource.CLOSED || Date.now() - lastSeen < STALE_MS) return;
        clearInterval(watchdog);
        source.close();
        es = null;
        void load();
      }, 5000);
      source.onopen = alive;
      source.addEventListener('ping', alive);
      source.onmessage = (msg) => {
        alive();
        const parsed = GenerateEvent.safeParse(JSON.parse(msg.data as string));
        if (parsed.success) dispatch({ type: 'event', event: parsed.data });
      };
      source.addEventListener('end', (msg) => {
        clearInterval(watchdog);
        source.close();
        setRunning(false);
        const status = GenerateJobStatus.safeParse(
          (JSON.parse((msg as MessageEvent<string>).data) as { status?: unknown }).status,
        );
        if (status.success) setJob((j) => (j ? { ...j, status: status.data } : j));
      });
      source.onerror = () => {
        if (source.readyState !== EventSource.CLOSED || stopped) return;
        es = null;
        retry = setTimeout(() => void load(), 3000);
      };
    };
    void load();
    return () => {
      stopped = true;
      es?.close();
      clearTimeout(retry);
      clearInterval(watchdog);
    };
  }, [jobId]);

  // Once the final result is on screen (tab visible), a later plain `/generate` visit opens a
  // fresh form instead of this job.
  useEffect(() => {
    if (!jobId || running || gone || !job) return;
    const markSeen = () => {
      if (document.visibilityState === 'visible' && readStoredJob()?.id === jobId) {
        storeJob({ id: jobId, seen: true });
      }
    };
    markSeen();
    document.addEventListener('visibilitychange', markSeen);
    return () => document.removeEventListener('visibilitychange', markSeen);
  }, [jobId, running, gone, job]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!providerReady) return;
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
    const { job: started } = GenerateJobResponse.parse(await res.json());
    dispatch({ type: 'reset' });
    storeJob({ id: started.id, seen: false });
    fromStorage.current = false;
    setJob(started);
    follow(started.id);
  };

  const cancel = async () => {
    if (jobId) await fetch(`/api/generate/jobs/${jobId}/cancel`, { method: 'POST' });
  };

  const startOver = () => {
    if (jobId) forgetStoredJob(jobId);
    dispatch({ type: 'reset' });
    setJobId(null);
    setJob(null);
    setGone(false);
    setRunning(false);
    window.history.replaceState(null, '', '/generate');
  };

  if (jobId) {
    return (
      <AppShell
        section="generate"
        crumb={running ? 'generating' : 'generation'}
        status={
          running && (
            <span>You can close this tab. The problem appears in Problems when ready.</span>
          )
        }
      >
        <ProgressView
          progress={progress}
          inputs={job?.inputs}
          running={running}
          gone={gone}
          onCancel={() => void cancel()}
          onStartOver={startOver}
          onPasteText={() => {
            startOver();
            setSource('text');
          }}
        />
      </AppShell>
    );
  }

  return (
    <AppShell section="generate" crumb="new problem">
      <form
        onSubmit={(e) => void submit(e)}
        aria-label="Generate problem"
        className="flex h-full min-h-[520px]"
      >
        <section className="flex min-w-0 flex-[999_1_560px] flex-col border-r border-ide-border">
          <div
            role="tablist"
            aria-label="Offer source"
            className="flex h-[35px] shrink-0 bg-ide-bar"
          >
            {(
              [
                ['url', 'offer url'],
                ['text', 'offer.txt'],
              ] as const
            ).map(([s, name]) => {
              const active = source === s;
              return (
                <button
                  key={s}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSource(s)}
                  className={`h-[35px] border-t border-r border-r-ide-border px-4 font-mono text-xs ${
                    active
                      ? 'border-t-ide-accent bg-ide-bg text-white'
                      : 'border-t-transparent border-b border-b-ide-border text-ide-muted hover:text-ide-text'
                  }`}
                >
                  {name}
                </button>
              );
            })}
            <div className="flex-1 border-b border-ide-border" />
          </div>

          {source === 'text' ? (
            <OfferEditor value={offerText} onChange={setOfferText} />
          ) : (
            <div className="flex flex-1 flex-col gap-2 p-6">
              <label htmlFor="offer-url" className="font-medium text-white">
                Job offer URL
              </label>
              <input
                id="offer-url"
                type="url"
                required
                // Arriving from "+" (or switching to this tab) puts the cursor straight in the field.
                autoFocus
                placeholder="https://jobs.example.com/…"
                value={offerUrl}
                onChange={(e) => setOfferUrl(e.target.value)}
                className={`${ui.field} h-8 max-w-[640px] px-2.5 font-mono text-xs`}
              />
              <span className="text-ide-muted">
                Public job boards and career pages. If the page needs a login, paste the text in
                offer.txt instead.
              </span>
            </div>
          )}
        </section>

        <aside className="flex min-w-[280px] flex-[1_1_280px] flex-col bg-ide-panel">
          <div className="flex h-[35px] shrink-0 items-center border-b border-ide-border px-4 text-[11px] font-semibold tracking-[0.8px] text-[#bbbbbb] uppercase">
            Settings
          </div>
          <div className="flex flex-col gap-4 p-4">
            <div className="flex flex-col gap-1">
              <label htmlFor="language" className={fieldLabel}>
                Language
              </label>
              <select
                id="language"
                value={language}
                onChange={(e) => setLanguage(e.target.value as '' | GeneratorLanguage)}
                className={select}
              >
                <option value="">From the offer</option>
                <option value="typescript">TypeScript</option>
                <option value="python">Python</option>
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="difficulty" className={fieldLabel}>
                Difficulty
              </label>
              <select
                id="difficulty"
                value={difficulty}
                onChange={(e) => setDifficulty(e.target.value as '' | Difficulty)}
                className={select}
              >
                <option value="">From seniority</option>
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="duration" className={fieldLabel}>
                Duration
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="duration"
                  type="number"
                  inputMode="numeric"
                  min={20}
                  max={120}
                  placeholder="50"
                  value={duration}
                  onChange={(e) => setDuration(e.target.value)}
                  className={`${ui.field} w-[72px] font-mono text-xs`}
                />
                <span className="text-ide-muted">minutes</span>
              </div>
            </div>

            <div className="border-t border-ide-border pt-4">
              <ProviderStatusPanel />
            </div>

            <div className="flex flex-col gap-2.5 border-t border-ide-border pt-4">
              {formError && (
                <p role="alert" className="text-ide-error">
                  {formError}
                </p>
              )}
              <button
                type="submit"
                className={`${ui.primary} h-8 w-full`}
                disabled={!providerReady}
                title={providerReady ? undefined : 'Configure a working model in Settings first'}
              >
                Generate
              </button>
              <span className="leading-normal text-ide-muted">
                Usually 20–60 min (model calls, then Docker validation and up to 4 repair rounds).
                Runs in the background: you can close this tab.
              </span>
            </div>
          </div>
        </aside>
      </form>
    </AppShell>
  );
}

const MIN_GUTTER_LINES = 30;

/**
 * Textarea with an editor gutter. Numbers sit in a scroll-synced backdrop that mirrors the
 * text (same font, padding and wrapping), so soft-wrapped lines keep their number aligned.
 */
function OfferEditor({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const backdrop = useRef<HTMLDivElement>(null);
  const lines = value.split('\n');
  while (lines.length < MIN_GUTTER_LINES) lines.push('');
  const text =
    'm-0 box-border pt-3 pr-4 pb-3 pl-[52px] font-mono text-[13px] leading-5 whitespace-pre-wrap break-words [overflow-wrap:anywhere]';

  return (
    <div className="relative min-h-[480px] flex-1 overflow-hidden bg-ide-bg">
      <div
        ref={backdrop}
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 overflow-y-scroll [scrollbar-width:thin] ${text}`}
      >
        {lines.map((line, i) => (
          <div key={i} className="relative">
            <span className="absolute -left-[52px] w-9 text-right text-ide-faint">{i + 1}</span>
            <span className="invisible">{line || ' '}</span>
          </div>
        ))}
      </div>
      <label htmlFor="offer-text" className="sr-only">
        Job offer text
      </label>
      <textarea
        id="offer-text"
        required
        minLength={50}
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onScroll={(e) => {
          if (backdrop.current) backdrop.current.scrollTop = e.currentTarget.scrollTop;
        }}
        placeholder="Paste the full job offer here: role, stack, responsibilities, requirements."
        className={`absolute inset-0 resize-none overflow-y-scroll border-0 bg-transparent text-[#d4d4d4] outline-none [scrollbar-width:thin] placeholder:text-[#6e6e6e] ${text}`}
      />
    </div>
  );
}

const TONE: Record<LogTone, string> = {
  info: 'text-ide-muted',
  run: 'text-ide-link',
  ok: 'text-ide-ok',
  warn: 'text-ide-warn',
  error: 'text-ide-error',
};

function ProgressView({
  progress,
  inputs,
  running,
  gone,
  onCancel,
  onStartOver,
  onPasteText,
}: {
  progress: ProgressState;
  inputs?: GenerateJobInputs | undefined;
  running: boolean;
  gone: boolean;
  onCancel: () => void;
  onStartOver: () => void;
  /** Back to the form on the offer.txt tab (the URL could not be fetched). */
  onPasteText: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [running]);

  const offer = progress.offer;
  const done = progress.done;
  const failed = Boolean(progress.error) || (done && !done.valid);
  const endMs = running ? now : progress.lastAt ? Date.parse(progress.lastAt) : now;
  const lastValidation = progress.validations.at(-1);
  const percent = Math.round(progressFraction(progress) * 100);

  return (
    <main className="flex min-h-full flex-col">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b border-ide-border px-6 py-5">
        <div className="flex min-w-0 flex-[1_1_360px] flex-col gap-1">
          <h1 className="m-0 text-[15px] font-semibold text-white">
            {done?.title ??
              (offer
                ? `${offer.company}, ${offer.product}`
                : gone
                  ? 'Generation not found'
                  : 'Generating a problem')}
          </h1>
          <span className="text-ide-muted" data-testid="offer-summary">
            {offer
              ? `${offer.language} · ${offer.seniority} · ${offer.domain} · stack: ${offer.stack.join(', ')}`
              : gone
                ? 'Job offer analysis unavailable'
                : 'Reading the job offer…'}
          </span>
          {inputs && (
            <span
              className="truncate font-mono text-[11px] text-ide-faint"
              data-testid="inputs-summary"
              title={inputs.offerUrl}
            >
              {describeInputs(inputs)}
            </span>
          )}
        </div>
        <div className="flex gap-6 font-mono text-xs">
          <Stat label="Elapsed" value={formatElapsed(progress.startedAt, endMs)} />
          <Stat label="Stage" value={gone && !done ? 'stopped' : currentStage(progress)} />
        </div>
        {running ? (
          <button type="button" onClick={onCancel} className={ui.secondary}>
            Cancel
          </button>
        ) : (
          <button type="button" onClick={onStartOver} className={ui.secondary}>
            New problem
          </button>
        )}
      </div>

      <div
        className="h-0.5 bg-ide-border"
        role="progressbar"
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Generation progress"
      >
        <div
          className={`h-0.5 transition-[width] ${failed ? 'bg-ide-error' : 'bg-ide-accent'}`}
          style={{ width: `${percent}%` }}
        />
      </div>

      {gone && !done && !progress.error && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 border-b border-l-2 border-ide-border border-l-ide-warn px-6 py-3"
        >
          <span className="flex-1 text-white">
            The server no longer knows this generation (it was probably restarted), so it stopped.
            If it had finished, the problem is in Problems; otherwise start a new one.
          </span>
          <Link to="/" className={`${ui.secondary} hover:no-underline`}>
            Open Problems
          </Link>
        </div>
      )}

      {(done || progress.error) && (
        <div
          role="status"
          className={`flex flex-wrap items-center gap-3 border-b border-ide-border border-l-2 px-6 py-3 ${failed ? 'border-l-ide-error' : 'border-l-ide-ok'}`}
        >
          <span className="flex-1 text-white">
            {done?.valid
              ? `Valid after ${done.rounds} round(s), saved as ${done.problemId ?? done.title}.`
              : done
                ? `Still invalid after ${done.rounds} round(s): not saved.`
                : progress.error}
          </span>
          {done?.valid && (
            <Link to="/" className={`${ui.primary} hover:no-underline`}>
              Open Problems
            </Link>
          )}
          {!running && progress.error && /paste the offer text/i.test(progress.error) && (
            <button type="button" onClick={onPasteText} className={ui.primary}>
              Paste the offer text
            </button>
          )}
        </div>
      )}

      {progress.company && <CompanyPanel profile={progress.company} />}

      <div className="flex h-[35px] shrink-0 items-center gap-4 border-b border-ide-border bg-ide-bar px-4 text-[11px] font-semibold tracking-[0.8px] text-[#bbbbbb] uppercase">
        <span className="border-b border-white py-2 text-white">Output</span>
        {lastValidation && (
          <span data-testid="validation" className="font-normal tracking-normal normal-case">
            <span className={lastValidation.valid ? 'text-ide-ok' : 'text-ide-warn'}>
              validation {lastValidation.round}/{lastValidation.maxRounds}
            </span>
            <span className="text-ide-muted">
              {' · '}
              {lastValidation.checks.map((c) => `${c.ok ? '✔' : '✘'} ${c.name}`).join('  ')}
              {' · '}
              bugs {lastValidation.calibration.bugsOk ? 'ok' : 'off target'} · feature{' '}
              {lastValidation.calibration.featureOk ? 'ok' : 'missing'}
            </span>
          </span>
        )}
        <span className="flex-1" />
        <span className="font-normal tracking-normal text-[#8b8b8b] normal-case">
          bugs, tests and solution are redacted
        </span>
      </div>

      <div
        className="flex-1 overflow-x-auto py-3 font-mono text-xs leading-5"
        data-testid="steps"
        aria-live="polite"
      >
        {progress.log.length === 0 && !gone && (
          <div className="px-6 text-ide-muted">Waiting for the generator…</div>
        )}
        {progress.log.map((l, i) => {
          const last = running && i === progress.log.length - 1;
          return (
            <div key={i} className="flex gap-4 px-6 whitespace-pre">
              <span className="text-ide-faint">
                {formatElapsed(progress.startedAt, Date.parse(l.at))}
              </span>
              <span className={`w-16 shrink-0 ${TONE[l.tone]}`}>{l.tag}</span>
              <span className={last ? 'text-white' : 'text-ide-text'}>
                {l.text}
                {last && (
                  <span className="ml-1 inline-block h-3.5 w-[7px] animate-pulse bg-ide-text align-[-2px]" />
                )}
              </span>
            </div>
          );
        })}
      </div>
    </main>
  );
}

/** Readable source label: `qonto.com/en/blog` (search pages: `web search`). */
function sourceLabel(raw: string): string {
  try {
    const u = new URL(raw);
    if (/(^|\.)duckduckgo\.com$/.test(u.hostname)) return 'web search';
    const label = `${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\/$/, '')}`;
    return label.length > 48 ? `${label.slice(0, 47)}…` : label;
  } catch {
    return raw.slice(0, 48);
  }
}

/** Company profile from the research step (public sources, no spoilers). */
function CompanyPanel({ profile }: { profile: CompanyProfile }) {
  const rows: [string, string | string[]][] = [
    ['Entities', profile.entities],
    ['Stack', profile.stack],
    ['Engineering', profile.engineering],
    ['Scale', profile.scale],
    ['Interview format', profile.interviewFormat],
  ];
  return (
    <details open className="border-b border-ide-border" data-testid="company-profile">
      <summary className="flex h-[35px] cursor-pointer items-center gap-2 bg-ide-bar px-4 text-[11px] font-semibold tracking-[0.8px] text-[#bbbbbb] uppercase select-none">
        Company profile
        <span className="font-normal tracking-normal text-ide-muted normal-case">
          {profile.company}
          {profile.website ? ` · ${sourceLabel(profile.website)}` : ''}
        </span>
      </summary>
      <div className="flex flex-col gap-2 px-6 py-3">
        <p className="m-0 max-w-[900px] text-ide-text">{profile.summary}</p>
        <dl className="m-0 grid max-w-[900px] grid-cols-[140px_1fr] gap-x-4 gap-y-1.5">
          {rows.map(([label, value]) =>
            (Array.isArray(value) ? value.length === 0 : !value || value === 'unknown') ? null : (
              <div key={label} className="contents">
                <dt className="text-ide-muted">{label}</dt>
                <dd className="m-0 text-ide-text">
                  {Array.isArray(value) ? (
                    label === 'Engineering' ? (
                      <ul className="m-0 list-disc pl-4">
                        {value.map((v) => (
                          <li key={v}>{v}</li>
                        ))}
                      </ul>
                    ) : (
                      <span className="flex flex-wrap gap-1">
                        {value.map((v) => (
                          <span
                            key={v}
                            className="rounded-sm bg-ide-bar px-1.5 font-mono text-[11px] text-ide-text"
                          >
                            {v}
                          </span>
                        ))}
                      </span>
                    )
                  ) : (
                    value
                  )}
                </dd>
              </div>
            ),
          )}
          {profile.sources.length > 0 && (
            <div className="contents">
              <dt className="text-ide-muted">Sources</dt>
              <dd className="m-0 flex flex-wrap gap-x-3 font-mono text-[11px]">
                {profile.sources.map((s) => (
                  <a
                    key={s}
                    href={s}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="text-ide-link"
                  >
                    {sourceLabel(s)}
                  </a>
                ))}
              </dd>
            </div>
          )}
        </dl>
      </div>
    </details>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="font-sans text-[11px] text-[#8b8b8b]">{label}</span>
      <span className="text-white">{value}</span>
    </div>
  );
}
