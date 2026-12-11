import type { CompanyProfile, GenerateEvent, GenerateStep, OfferSummary } from '@codespar/shared';

/** UI state derived from the (spoiler-free) generator event stream. */
export interface StepRow {
  key: string;
  step: GenerateStep;
  round?: number;
  status: 'started' | 'done' | 'failed';
  message?: string;
}

export type LogTone = 'info' | 'run' | 'ok' | 'warn' | 'error';

/** One line of the Output panel. Built only from generator-authored, spoiler-free fields. */
export interface LogLine {
  at: string;
  tag: string;
  tone: LogTone;
  text: string;
}

export interface ProgressState {
  steps: StepRow[];
  offer?: OfferSummary;
  company?: CompanyProfile;
  validations: Extract<GenerateEvent, { type: 'validation' }>[];
  done?: Extract<GenerateEvent, { type: 'done' }>;
  error?: string;
  /** `at` of the first and last events (elapsed time). */
  startedAt?: string;
  lastAt?: string;
  log: LogLine[];
}

export const STEP_LABELS: Record<GenerateStep, string> = {
  offer: 'Read the job offer',
  analyze: 'Extract company, product, stack, seniority',
  research: 'Research the company',
  design: 'Choose a mini-domain and design the exercise',
  reference: 'Write the reference codebase + visible tests',
  'hidden-tests': 'Write the hidden grading tests',
  workspace: 'Prepare the starting workspace',
  docs: 'Write the brief and interviewer notes',
  assemble: 'Assemble the package',
  validate: 'Validate in Docker',
  repair: 'Repair after failed validation',
  save: 'Save to data/problems',
};

/** Pipeline order for the progress bar (`repair` loops back into `validate`). */
const STEP_ORDER: GenerateStep[] = [
  'offer',
  'analyze',
  'research',
  'design',
  'reference',
  'hidden-tests',
  'workspace',
  'docs',
  'assemble',
  'validate',
  'save',
];

const SHORT_TAG: Partial<Record<GenerateStep, string>> = { 'hidden-tests': 'tests' };

export const emptyProgress: ProgressState = { steps: [], validations: [], log: [] };

function logLine(e: GenerateEvent): LogLine {
  switch (e.type) {
    case 'step': {
      const round = e.round ? ` (round ${e.round})` : '';
      const message = e.message ? ` · ${e.message}` : '';
      return {
        at: e.at,
        tag: SHORT_TAG[e.step] ?? e.step,
        tone: e.status === 'started' ? 'run' : e.status === 'done' ? 'ok' : 'error',
        // A started step with its own message ("Researching Acme…") shows just that message.
        text:
          e.status === 'started' && e.message
            ? `${e.message}${round}`
            : `${STEP_LABELS[e.step]}${round}${message}`,
      };
    }
    case 'offer':
      return {
        at: e.at,
        tag: 'parse',
        tone: 'ok',
        text: `${e.offer.company}, ${e.offer.product} · stack: ${e.offer.stack.join(', ')} · seniority: ${e.offer.seniority}`,
      };
    case 'company':
      return {
        at: e.at,
        tag: 'research',
        tone: 'ok',
        text: [
          `${e.profile.company} profile`,
          `${e.profile.entities.length} business entities`,
          e.profile.stack.length ? `stack: ${e.profile.stack.slice(0, 6).join(', ')}` : '',
          `${e.profile.sources.length} sources`,
        ]
          .filter(Boolean)
          .join(' · '),
      };
    case 'validation': {
      const passed = e.checks.filter((c) => c.ok).length;
      return {
        at: e.at,
        tag: 'validate',
        tone: e.valid ? 'ok' : 'warn',
        text: `round ${e.round}/${e.maxRounds}: ${e.valid ? 'valid' : 'not valid yet'} · ${passed}/${e.checks.length} checks · ${e.calibration.files} source+test files (target ${e.calibration.target.files.join('–')}), ${e.calibration.totalFiles} in total, ${e.calibration.loc} LOC (target ${e.calibration.target.loc.join('–')})`,
      };
    }
    case 'done':
      return {
        at: e.at,
        tag: 'done',
        tone: e.valid ? 'ok' : 'error',
        text: e.valid
          ? `${e.title} saved after ${e.rounds} round(s)`
          : `${e.title} still invalid after ${e.rounds} round(s), not saved`,
      };
    case 'error':
      return { at: e.at, tag: 'error', tone: 'error', text: e.message };
  }
}

function applyEvent(state: ProgressState, e: GenerateEvent): ProgressState {
  switch (e.type) {
    case 'step': {
      const key = `${e.step}#${e.round ?? 0}`;
      const row: StepRow = {
        key,
        step: e.step,
        status: e.status,
        ...(e.round ? { round: e.round } : {}),
        ...(e.message ? { message: e.message } : {}),
      };
      const exists = state.steps.some((s) => s.key === key);
      return {
        ...state,
        steps: exists ? state.steps.map((s) => (s.key === key ? row : s)) : [...state.steps, row],
      };
    }
    case 'offer':
      return { ...state, offer: e.offer };
    case 'company':
      return { ...state, company: e.profile };
    case 'validation':
      return { ...state, validations: [...state.validations, e] };
    case 'done':
      return { ...state, done: e };
    case 'error':
      return { ...state, error: e.message };
  }
}

export function reduceProgress(state: ProgressState, e: GenerateEvent): ProgressState {
  const next = applyEvent(state, e);
  // A second `offer` event only refines the mini-domain (after the company research).
  const line =
    e.type === 'offer' && state.offer
      ? { at: e.at, tag: 'parse', tone: 'ok' as const, text: `mini-domain: ${e.offer.domain}` }
      : logLine(e);
  return {
    ...next,
    startedAt: state.startedAt ?? e.at,
    lastAt: e.at,
    log: [...state.log, line],
  };
}

/** 0–1 position in the pipeline (1 once the job is done). */
export function progressFraction(state: ProgressState): number {
  if (state.done) return 1;
  let furthest = 0;
  for (const s of state.steps) {
    const i = STEP_ORDER.indexOf(s.step === 'repair' ? 'validate' : s.step);
    const reached = s.status === 'started' ? i : i + 1;
    if (reached > furthest) furthest = reached;
  }
  return furthest / STEP_ORDER.length;
}

/** Current stage label, e.g. `validate 2/4` or `design`. */
export function currentStage(state: ProgressState): string {
  if (state.done) return state.done.valid ? 'done' : 'failed';
  if (state.error) return 'failed';
  const last = state.steps.at(-1);
  if (!last) return 'queued';
  const tag = SHORT_TAG[last.step] ?? last.step;
  const max = state.validations.at(-1)?.maxRounds;
  return last.round ? `${tag} ${last.round}${max ? `/${max}` : ''}` : tag;
}

/** `mm:ss` (or `h:mm:ss`) between an ISO instant and `toMs`. */
export function formatElapsed(fromIso: string | undefined, toMs: number): string {
  if (!fromIso) return '00:00';
  const total = Math.max(0, Math.floor((toMs - Date.parse(fromIso)) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}
