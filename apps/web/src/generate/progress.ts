import type { GenerateEvent, GenerateStep, OfferSummary } from '@mock-coding/shared';

/** UI state derived from the (spoiler-free) generator event stream. */
export interface StepRow {
  key: string;
  step: GenerateStep;
  round?: number;
  status: 'started' | 'done' | 'failed';
  message?: string;
}

export interface ProgressState {
  steps: StepRow[];
  offer?: OfferSummary;
  validations: Extract<GenerateEvent, { type: 'validation' }>[];
  done?: Extract<GenerateEvent, { type: 'done' }>;
  error?: string;
}

export const STEP_LABELS: Record<GenerateStep, string> = {
  offer: 'Read the job offer',
  analyze: 'Extract company, product, stack, seniority',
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

export const emptyProgress: ProgressState = { steps: [], validations: [] };

export function reduceProgress(state: ProgressState, e: GenerateEvent): ProgressState {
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
    case 'validation':
      return { ...state, validations: [...state.validations, e] };
    case 'done':
      return { ...state, done: e };
    case 'error':
      return { ...state, error: e.message };
  }
}
