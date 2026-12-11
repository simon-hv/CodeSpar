import { z } from 'zod';
import { Difficulty, ProblemId } from './problem.js';

/**
 * Problem generator API (SPEC §8).
 *
 * Progress events are what the user sees while a problem is generated. They are STRICT and
 * carry only coarse, spoiler-free data (step names, counts, check names + ok flags). Bug ids,
 * symptoms, hints, locations, test output and solution content never go into an event.
 */

export const GeneratorLanguage = z.enum(['typescript', 'python']);
export type GeneratorLanguage = z.infer<typeof GeneratorLanguage>;

/** `POST /api/generate` — exactly one of `offerUrl` / `offerText`. */
export const GenerateRequest = z
  .strictObject({
    offerUrl: z.url({ protocol: /^https?$/ }).optional(),
    offerText: z.string().min(50, 'paste the full job offer').max(100_000).optional(),
    language: GeneratorLanguage.optional(),
    difficulty: Difficulty.optional(),
    durationMinutes: z.number().int().min(20).max(120).optional(),
  })
  .refine((r) => Boolean(r.offerUrl) !== Boolean(r.offerText), {
    message: 'give exactly one of offerUrl or offerText',
  });
export type GenerateRequest = z.infer<typeof GenerateRequest>;

export const GenerateStep = z.enum([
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
  'repair',
  'save',
]);
export type GenerateStep = z.infer<typeof GenerateStep>;

export const GenerateStepStatus = z.enum(['started', 'done', 'failed']);

/** Public offer analysis (company / stack: no spoilers). */
export const OfferSummary = z.strictObject({
  company: z.string(),
  product: z.string(),
  stack: z.array(z.string()),
  seniority: z.string(),
  domain: z.string(),
  language: GeneratorLanguage,
});
export type OfferSummary = z.infer<typeof OfferSummary>;

/**
 * Public company profile from the research step (company website, careers/engineering pages,
 * web search). Built before the exercise is designed, so it carries no spoilers.
 */
export const CompanyProfile = z.strictObject({
  company: z.string(),
  /** Homepage that was read, when one was found. */
  website: z.url({ protocol: /^https?$/ }).optional(),
  /** What the product does, for whom. */
  summary: z.string(),
  /** Real business entities (e.g. invoice, card, merchant). */
  entities: z.array(z.string()),
  stack: z.array(z.string()),
  /** Engineering blog / tech hints. */
  engineering: z.array(z.string()),
  /** Scale (users, customers, volume, team size), or "unknown". */
  scale: z.string(),
  /** Interview format the company is publicly known to run, or "unknown". */
  interviewFormat: z.string(),
  /** Pages actually read (http(s) URLs). */
  sources: z.array(z.url({ protocol: /^https?$/ })),
});
export type CompanyProfile = z.infer<typeof CompanyProfile>;

/** Codebase size target for a seniority × duration (SPEC §8, research doc §5). */
export const SizeTarget = z.strictObject({
  /** Source + test files (what the candidate reads), [min, max]. */
  files: z.tuple([z.number().int(), z.number().int()]),
  /** Non-blank source + test lines, [min, max]. */
  loc: z.tuple([z.number().int(), z.number().int()]),
  /** Cap on every workspace file (config, data and README included). */
  maxTotalFiles: z.number().int(),
});
export type SizeTarget = z.infer<typeof SizeTarget>;

/** Calibration heuristics (SPEC §8 size targets). Only counts + flags. */
export const Calibration = z.strictObject({
  /** Source + test files (config, README and data fixtures excluded). */
  files: z.number().int(),
  sourceFiles: z.number().int(),
  testFiles: z.number().int(),
  /** Every file of the starting workspace. */
  totalFiles: z.number().int(),
  loc: z.number().int(),
  target: SizeTarget,
  filesInRange: z.boolean(),
  locInRange: z.boolean(),
  totalFilesOk: z.boolean(),
  /** 1–2 bugs, of different kinds when there are 2 (count deliberately not exposed). */
  bugsOk: z.boolean(),
  featureOk: z.boolean(),
});
export type Calibration = z.infer<typeof Calibration>;

export const ValidationCheck = z.strictObject({ name: z.string(), ok: z.boolean() });

export const GenerateEvent = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('step'),
    at: z.string(),
    step: GenerateStep,
    status: GenerateStepStatus,
    /** Generator-authored, spoiler-free text (never model output). */
    message: z.string().optional(),
    round: z.number().int().optional(),
  }),
  z.strictObject({ type: z.literal('offer'), at: z.string(), offer: OfferSummary }),
  z.strictObject({ type: z.literal('company'), at: z.string(), profile: CompanyProfile }),
  z.strictObject({
    type: z.literal('validation'),
    at: z.string(),
    round: z.number().int(),
    maxRounds: z.number().int(),
    valid: z.boolean(),
    checks: z.array(ValidationCheck),
    calibration: Calibration,
  }),
  z.strictObject({
    type: z.literal('done'),
    at: z.string(),
    valid: z.boolean(),
    rounds: z.number().int(),
    /** Set when the problem was saved under data/problems/<id>. */
    problemId: ProblemId.optional(),
    title: z.string(),
    language: GeneratorLanguage,
  }),
  z.strictObject({ type: z.literal('error'), at: z.string(), message: z.string() }),
]);
export type GenerateEvent = z.infer<typeof GenerateEvent>;

export const GenerateJobStatus = z.enum(['running', 'done', 'failed', 'cancelled']);
export type GenerateJobStatus = z.infer<typeof GenerateJobStatus>;

export const GenerateJobId = z.string().regex(/^[a-f0-9]{16}$/, 'invalid job id');

/**
 * What the user asked for, echoed back so a reloaded page can show it. A pasted offer is
 * summarised by its length (the text itself is not sent back).
 */
export const GenerateJobInputs = z.strictObject({
  source: z.enum(['url', 'text']),
  offerUrl: z.string().optional(),
  offerChars: z.number().int().optional(),
  language: GeneratorLanguage.optional(),
  difficulty: Difficulty.optional(),
  durationMinutes: z.number().int().optional(),
});
export type GenerateJobInputs = z.infer<typeof GenerateJobInputs>;

/** Job header without its event log (`GET /api/generate/jobs`). */
export const GenerateJobSummary = z.strictObject({
  id: GenerateJobId,
  status: GenerateJobStatus,
  createdAt: z.string(),
  finishedAt: z.string().optional(),
  inputs: GenerateJobInputs,
  /** Problem title once known (`done`), else `company, product` from the offer analysis. */
  title: z.string().optional(),
  /** Set when the problem was saved under data/problems/<id>. */
  problemId: ProblemId.optional(),
});
export type GenerateJobSummary = z.infer<typeof GenerateJobSummary>;

/** `POST /api/generate` response, `GET /api/generate/jobs/:id` */
export const GenerateJob = GenerateJobSummary.extend({ events: z.array(GenerateEvent) });
export type GenerateJob = z.infer<typeof GenerateJob>;

export const GenerateJobResponse = z.strictObject({ job: GenerateJob });
export type GenerateJobResponse = z.infer<typeof GenerateJobResponse>;

/** `GET /api/generate/jobs`: running + recently finished jobs, newest first. */
export const GenerateJobList = z.strictObject({ jobs: z.array(GenerateJobSummary) });
export type GenerateJobList = z.infer<typeof GenerateJobList>;
