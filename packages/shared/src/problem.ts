import { z } from 'zod';

/**
 * Problem package manifest (`problem.yaml`, SPEC §3).
 *
 * The manifest mixes public metadata with HIDDEN data (`bugs`, `feature.acceptance`, `rubric`,
 * `grading`). Never send a `ProblemManifest` to the browser or the candidate's agent: project it
 * with `toPublicProblem` first.
 */

export const ProblemId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{1,63}$/, 'id must be a lowercase slug (a-z, 0-9, -)');
export type ProblemId = z.infer<typeof ProblemId>;

export const Difficulty = z.enum(['easy', 'medium', 'hard']);
export type Difficulty = z.infer<typeof Difficulty>;

export const AgentMode = z.enum(['edit', 'chat']);
export type AgentMode = z.infer<typeof AgentMode>;

/** Path relative to the problem folder / workspace: no absolute paths, no `..` segments. */
const RelativePath = z
  .string()
  .min(1)
  .refine(
    (p) => !p.startsWith('/') && !p.split(/[\\/]/).includes('..'),
    'must be a relative path without ".."',
  );

export const ProblemRuntime = z
  .object({
    /** Base image when no Dockerfile is given. Official `node`/`python` images only (arm64). */
    image: z.string().min(1).optional(),
    /** Dockerfile path relative to the problem folder. Build context = `workspace/`. */
    dockerfile: RelativePath.optional(),
    /** Run at image build (network allowed), never in the session. Only with `image`. */
    setup: z.string().min(1).optional(),
    /** Session/validation container network. Offline by default. */
    network: z.enum(['none', 'bridge']).default('none'),
  })
  .refine((r) => Boolean(r.image) !== Boolean(r.dockerfile), {
    message: 'runtime needs exactly one of `image` or `dockerfile`',
  })
  .refine((r) => !(r.dockerfile && r.setup), {
    message: '`setup` is only used with `image`; put setup steps in the Dockerfile',
  });
export type ProblemRuntime = z.infer<typeof ProblemRuntime>;

export const ProblemCommands = z.object({
  test: z.string().min(1),
  run: z.string().min(1).optional(),
});
export type ProblemCommands = z.infer<typeof ProblemCommands>;

export const ProblemBug = z.object({
  id: z.string().min(1),
  /** Bug category (logic, async, edge-case, api-assumption, data…); used for calibration. */
  kind: z.string().min(1).optional(),
  location: z.string().min(1),
  symptom: z.string().min(1),
  /** Escalating hint ladder, least revealing first. */
  hints: z.array(z.string().min(1)).min(1),
});
export type ProblemBug = z.infer<typeof ProblemBug>;

export const ProblemFeature = z.object({
  /** Public: one-line summary also shown in the brief. */
  summary: z.string().min(1),
  /** Hidden: grading criteria (the brief carries the candidate-facing version). */
  acceptance: z.array(z.string().min(1)).default([]),
});
export type ProblemFeature = z.infer<typeof ProblemFeature>;

export const ProblemGrading = z.object({
  /** Where `hidden/tests/*` is copied inside the workspace for grading. */
  hidden_tests_dest: RelativePath.default('tests/hidden'),
  /** Command running visible + hidden tests; defaults to `commands.test`. */
  command: z.string().min(1).optional(),
});
export type ProblemGrading = z.infer<typeof ProblemGrading>;

export const ProblemManifest = z.object({
  id: ProblemId,
  title: z.string().min(1),
  language: z.string().min(1),
  difficulty: Difficulty,
  duration_minutes: z.number().int().min(5).max(240),
  company_context: z.string().min(1).optional(),
  runtime: ProblemRuntime,
  commands: ProblemCommands,
  agent: z.object({ mode: AgentMode.default('edit') }).default({ mode: 'edit' }),
  // ---- hidden below ----
  bugs: z.array(ProblemBug).default([]),
  feature: ProblemFeature.optional(),
  rubric: z.record(z.string(), z.number().min(0).max(1)).optional(),
  grading: ProblemGrading.default({ hidden_tests_dest: 'tests/hidden' }),
});
export type ProblemManifest = z.infer<typeof ProblemManifest>;

export const ProblemSource = z.enum(['seed', 'generated']);
export type ProblemSource = z.infer<typeof ProblemSource>;

/**
 * The only problem shape allowed to leave the server. Strict: unknown keys are rejected, so a
 * hidden field can't slip through a careless spread.
 */
export const PublicProblem = z.strictObject({
  id: ProblemId,
  title: z.string(),
  language: z.string(),
  difficulty: Difficulty,
  durationMinutes: z.number().int(),
  companyContext: z.string().optional(),
  source: ProblemSource,
  commands: z.strictObject({ test: z.string(), run: z.string().optional() }),
  agent: z.strictObject({ mode: AgentMode }),
  feature: z.strictObject({ summary: z.string() }).optional(),
});
export type PublicProblem = z.infer<typeof PublicProblem>;

/** Explicit allow-list projection (never spread the manifest). */
export function toPublicProblem(manifest: ProblemManifest, source: ProblemSource): PublicProblem {
  return PublicProblem.parse({
    id: manifest.id,
    title: manifest.title,
    language: manifest.language,
    difficulty: manifest.difficulty,
    durationMinutes: manifest.duration_minutes,
    ...(manifest.company_context ? { companyContext: manifest.company_context } : {}),
    source,
    commands: {
      test: manifest.commands.test,
      ...(manifest.commands.run ? { run: manifest.commands.run } : {}),
    },
    agent: { mode: manifest.agent.mode },
    ...(manifest.feature ? { feature: { summary: manifest.feature.summary } } : {}),
  });
}

/** `GET /api/problems` */
export const ProblemListResponse = z.strictObject({ problems: z.array(PublicProblem) });
export type ProblemListResponse = z.infer<typeof ProblemListResponse>;

/** `GET /api/problems/:id` — public projection + candidate-facing brief (markdown). */
export const ProblemDetailResponse = z.strictObject({ problem: PublicProblem, brief: z.string() });
export type ProblemDetailResponse = z.infer<typeof ProblemDetailResponse>;
