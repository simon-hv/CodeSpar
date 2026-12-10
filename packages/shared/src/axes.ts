import { z } from 'zod';

/** The six SPEC §7 rubric axes. Shared by the report schema and the per-session summary. */
export const DebriefAxisId = z.enum([
  'understanding',
  'debugging',
  'agent_usage',
  'verification',
  'code_quality',
  'time_management',
]);
export type DebriefAxisId = z.infer<typeof DebriefAxisId>;

export const DEBRIEF_AXES: Record<DebriefAxisId, string> = {
  understanding: 'Problem understanding & exploration',
  debugging: 'Debugging method (reproduce → hypothesis → verify)',
  agent_usage: 'Agent usage (context, prompts, critical review)',
  verification: 'Verification (tests, edge cases, regressions)',
  code_quality: 'Code quality of the final diff',
  time_management: 'Time management',
};

/** Lightweight summary embedded in SessionInfo / the sessions list (public scores only). */
export const DebriefSummary = z.strictObject({
  available: z.boolean(),
  overallScore: z.number().min(1).max(5).optional(),
  axes: z
    .object({
      understanding: z.number().int().min(1).max(5),
      debugging: z.number().int().min(1).max(5),
      agent_usage: z.number().int().min(1).max(5),
      verification: z.number().int().min(1).max(5),
      code_quality: z.number().int().min(1).max(5),
      time_management: z.number().int().min(1).max(5),
    })
    .partial()
    .optional(),
  generatedAt: z.string(),
  error: z.string().optional(),
});
export type DebriefSummary = z.infer<typeof DebriefSummary>;
