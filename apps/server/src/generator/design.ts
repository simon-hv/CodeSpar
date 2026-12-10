import { GeneratorLanguage, ProblemId } from '@mock-coding/shared';
import { z } from 'zod';

/** Step 1 — offer analysis (public parts end up in the `offer` progress event). */
export const OfferAnalysis = z.object({
  company: z.string().min(1),
  product: z.string().min(1),
  stack: z.array(z.string()).default([]),
  seniority: z.string().min(1),
  business_summary: z.string().min(1),
  candidate_domains: z
    .array(z.object({ name: z.string().min(1), description: z.string().min(1) }))
    .min(1),
  chosen_domain: z.object({ name: z.string().min(1), why: z.string().min(1) }),
  language: GeneratorLanguage,
  /** Company homepage if the offer states it (research starting point). */
  website: z.string().nullish(),
});
export type OfferAnalysis = z.infer<typeof OfferAnalysis>;

/** Caps `s` at `max` chars, cutting at a sentence or word boundary with an ellipsis. */
export function clip(s: string, max: number): string {
  const t = s.trim().replace(/\s+/g, ' ');
  if (t.length <= max) return t;
  const head = t.slice(0, max - 1);
  const sentence = head.lastIndexOf('. ');
  if (sentence >= max * 0.6) return head.slice(0, sentence + 1);
  const space = head.lastIndexOf(' ');
  return `${(space >= max * 0.6 ? head.slice(0, space) : head).replace(/[\s,;:(–-]+$/, '')}…`;
}

const text = (max: number) => z.string().transform((s) => clip(s, max));
const list = (n: number, max: number) =>
  z
    .array(z.string())
    .default([])
    .transform((a) =>
      a
        .map((s) => clip(s, max))
        .filter(Boolean)
        .slice(0, n),
    );

/**
 * Step 2b — model summary of the company research. Built from untrusted web text, so every
 * field is length-capped; the public part becomes the `company` event.
 */
export const CompanyResearch = z.object({
  summary: text(700).pipe(z.string().min(1)),
  entities: list(15, 60),
  stack: list(15, 40),
  engineering: list(6, 240),
  scale: text(240).default('unknown'),
  interview_format: text(240).default('unknown'),
  domain_ideas: z
    .array(z.object({ name: text(120), description: text(300) }))
    .default([])
    .transform((a) => a.filter((d) => d.name).slice(0, 4)),
  chosen_domain: z.object({ name: text(120), why: text(300) }).nullish(),
});
export type CompanyResearch = z.infer<typeof CompanyResearch>;

export const BUG_KINDS = [
  'logic',
  'async',
  'edge-case',
  'data',
  'api-assumption',
  'state',
] as const;

/** Step 2 — HIDDEN design: bugs, feature, file plan. Never leaves the server. */
export const ProblemDesign = z.object({
  slug: ProblemId,
  title: z.string().min(3).max(80),
  company_context: z.string().min(1).max(120),
  summary: z.string().min(1),
  package_name: z
    .string()
    .regex(/^[a-z][a-z0-9_]{1,30}$/)
    .default('app'),
  files: z.array(z.object({ path: z.string().min(1), purpose: z.string().min(1) })).min(5),
  public_entry_points: z.array(z.string().min(1)).min(1),
  bugs: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9-]+$/),
        kind: z.enum(BUG_KINDS),
        location: z.string().min(1),
        mechanism: z.string().min(1),
        symptom: z.string().min(1),
        caught_by_visible_test: z.boolean(),
        hints: z.array(z.string().min(1)).min(2).max(4),
      }),
    )
    .min(1),
  feature: z.object({
    summary: z.string().min(1),
    acceptance: z.array(z.string().min(1)).min(1),
  }),
});
export type ProblemDesign = z.infer<typeof ProblemDesign>;

/** Hard design gate: 2–4 bugs, all of different kinds, ≥1 caught by a visible test, 1 feature. */
export function designIssues(d: ProblemDesign): string[] {
  const issues: string[] = [];
  if (d.bugs.length < 2 || d.bugs.length > 4) issues.push(`need 2–4 bugs (got ${d.bugs.length})`);
  const kinds = new Set(d.bugs.map((b) => b.kind));
  if (kinds.size !== d.bugs.length) issues.push('every bug must be of a different kind');
  if (!d.bugs.some((b) => b.caught_by_visible_test)) {
    issues.push('at least one bug must make a visible test fail');
  }
  if (new Set(d.bugs.map((b) => b.id)).size !== d.bugs.length)
    issues.push('bug ids must be unique');
  if (d.feature.acceptance.length === 0) issues.push('the feature needs acceptance criteria');
  return issues;
}
