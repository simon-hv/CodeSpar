import { z } from 'zod';

/**
 * SPEC §7 coach API. On-demand hints (never the solution) and the hint history shown in the
 * Coach tab. Everything here leaves the server as coach output/UI state: the hidden manifest
 * (bugs, hint ladders, notes) is never part of these schemas.
 */

/** `POST /api/sessions/:id/coach` — body may be empty (the client sends `{}`). */
export const CoachRequest = z.strictObject({
  /** What the candidate is stuck on. Omit/empty for a general hint from the coach. */
  question: z.string().max(2000).optional(),
});
export type CoachRequest = z.infer<typeof CoachRequest>;

export const CoachSource = z.enum(['model', 'fallback']);
export type CoachSource = z.infer<typeof CoachSource>;

/** The answer returned to the browser. `level` is the 0-based rung of the topic's ladder.
 *  The hidden bug id and the topic key are deliberately absent: they are escalation state
 *  server-side and must never reach the browser (the public problem projection excludes bugs). */
export const CoachReply = z.strictObject({
  ts: z.string(),
  hint: z.string().min(1).max(4000),
  level: z.number().int().min(0),
  /** True when the model reply was rejected as a spoiler and a safe fallback was used. */
  blocked: z.boolean(),
  source: CoachSource,
});
export type CoachReply = z.infer<typeof CoachReply>;

/** One hint in the Coach tab history (chronological). No hidden manifest fields. */
export const CoachHistoryEntry = z.strictObject({
  ts: z.string(),
  question: z.string().optional(),
  hint: z.string(),
  level: z.number().int().optional(),
  blocked: z.boolean().optional(),
  source: CoachSource.optional(),
});
export type CoachHistoryEntry = z.infer<typeof CoachHistoryEntry>;

/** `GET /api/sessions/:id/coach/history` */
export const CoachHistoryResponse = z.strictObject({ entries: z.array(CoachHistoryEntry) });
export type CoachHistoryResponse = z.infer<typeof CoachHistoryResponse>;
