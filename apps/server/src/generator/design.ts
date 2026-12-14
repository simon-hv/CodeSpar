import { GeneratorLanguage, ProblemId } from '@codespar/shared';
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
  /** Fictional company the README and brief use (never the offer's real company). */
  company_name: z.string().min(1).max(80).optional(),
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

/** Most bugs an AI-assisted round plants (research doc §5: 1 is normal, never more than 2). */
export const MAX_BUGS = 2;

/** Hard design gate: 1–2 bugs, of different kinds, ≥1 caught by a visible test, 1 feature. */
export function designIssues(d: ProblemDesign): string[] {
  const issues: string[] = [];
  if (d.bugs.length < 1 || d.bugs.length > MAX_BUGS)
    issues.push(`need 1–${MAX_BUGS} bugs (got ${d.bugs.length})`);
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

/** Legal-form / generic words of a company name that are not distinctive on their own. */
const GENERIC_NAME_WORDS =
  /^(inc|ltd|llc|gmbh|sas|sa|sarl|plc|corp|group|labs?|technologies|technology|tech|software|systems|solutions|the|and|company|france|europe|global|hq|app|apps|ai|io)$/i;

/**
 * Distinctive tokens of a real company name from the offer: the full name plus each capitalised
 * word of ≥ 4 letters that is not a legal form or generic word ("Acme Pay" → Acme Pay, Acme).
 */
export function companyNameTokens(company: string): string[] {
  const name = company.trim();
  if (!name || /^unknown$/i.test(name)) return [];
  const words = name
    .split(/[\s,()/&+-]+/)
    .filter((w) => w.length >= 4 && /^\p{Lu}/u.test(w) && !GENERIC_NAME_WORDS.test(w));
  return [...new Set([name, ...words])];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Real company names (`companyNameTokens`) found in `text`, case-sensitive, whole words. */
export function realNamesIn(text: string, tokens: string[]): string[] {
  return tokens.filter((t) =>
    new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(t)}(?![\\p{L}\\p{N}])`, 'u').test(text),
  );
}

/**
 * Real names in the design's public fields (title, company_context, summary): the exercise uses
 * a fictional company, never the offer's company nor a real competitor ("Stripe-like").
 */
export function designNameIssues(d: ProblemDesign, company: string): string[] {
  const issues: string[] = [];
  const found = realNamesIn(
    [d.title, d.company_name ?? '', d.company_context, d.summary].join('\n'),
    companyNameTokens(company),
  );
  if (found.length)
    issues.push(
      `title/company_name/company_context/summary use the real company name (${found.join(', ')}): use a fictional company and product name`,
    );
  if (/\b\p{Lu}[\p{L}\p{N}.]*-like\b/u.test(d.company_context))
    issues.push(
      'company_context names a real company ("X-like"): describe the sector only, e.g. "Fintech, B2B payments"',
    );
  return issues;
}
