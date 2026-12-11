import type { ProblemBug, ProblemManifest, SessionEvent } from '@mock-coding/shared';
import {
  buildProcessSnapshot,
  formatProcessSnapshot,
  formatRecentEvents,
  type ProcessSnapshot,
  type WorkspaceDiff,
} from './context.js';

export interface CoachPromptInputs {
  brief: string;
  notes: string;
  manifest: ProblemManifest;
  bug: ProblemBug | undefined;
  level: number;
  topic: string;
  question: string | undefined;
  previousHints: number;
  snapshot: ProcessSnapshot;
  recentEvents: SessionEvent[];
  diff: WorkspaceDiff;
}

/** Static system prompt: no hidden data, so it cannot leak by construction. */
export function buildCoachSystemPrompt(): string {
  return [
    'You are the hidden coach of mock-coding, an AI-assisted live-coding interview. You are the',
    "interviewer's observer: you see the hidden problem data, the session event log and the",
    "candidate's current diff, and you answer the candidate's on-demand questions with short hints.",
    "The candidate's own agent is a separate assistant; you are not it and you do not see their screen.",
    '',
    'HARD RULES (a reply that breaks them is rejected):',
    '- Prose only. Never write code, code blocks, patches, diffs, commands or file contents.',
    '- Never echo a line from hidden/solution.patch. The authorized hint rung below is the most',
    '  specific thing you may say; do not give the exact fix beyond it.',
    '- Stay within the authorized rung: do not add information from later rungs, hidden tests or',
    '  the rubric. Interviewer notes are for your judgment, not for reading out.',
    '- Never mention bug ids, file paths that only exist in hidden data, or any other hidden',
    '  identifier; refer to a bug by what the candidate asked about, if at all.',
    '- You may comment on process from the PROCESS SNAPSHOT (editing before reproducing, accepting',
    '  a diff in seconds, vague prompts to the agent, missing verification).',
    '- Be short: 2-4 sentences, one idea. If the question is vague, ask one clarifying question',
    '  or give a process nudge instead of guessing.',
    '- Do not tell the candidate to ask their agent for the answer, and do not claim to see their',
    '  screen or files you were not given.',
  ].join('\n');
}

function bugSection(
  manifest: ProblemManifest,
  bug: ProblemBug | undefined,
  level: number,
  previousHints: number,
): string[] {
  if (!bug) {
    return [
      'No specific bug matched this topic. Give a general hint or process feedback; do not invent',
      'a bug or reveal hidden data.',
    ];
  }
  const lines = [
    `BUG ${manifest.bugs.indexOf(bug) + 1} — ${bug.location}`,
    `AUTHORIZED HINT RUNG: ${level} (0-based; the candidate has already received ${previousHints} hint(s) on this topic; ladder has ${bug.hints.length} rung(s))`,
    `AUTHORIZED HINT (use this in your own words; do not use rungs ${level + 1}+ and do not reveal them): "${bug.hints[level] ?? ''}"`,
  ];
  const others = manifest.bugs.filter((other) => other !== bug);
  if (others.length > 0) {
    lines.push(
      '',
      'Other bugs in this problem (location only; do not hint at them unless the candidate asks):',
      ...others.map((other) => `- ${other.location}`),
    );
  }
  if (manifest.feature)
    lines.push('', `Feature (acceptance is hidden): ${manifest.feature.summary}`);
  return lines;
}

/** Events of the log shown verbatim to the coach (the snapshot summarizes the rest). */
export const COACH_RECENT_EVENTS = 40;

export interface CoachUserPrompt {
  prompt: string;
  /**
   * Length of the prompt's stable prefix (brief + interviewer notes: identical for every hint
   * of a session). API-key providers mark it for prompt caching (SPEC §7).
   */
  cachePrefixChars: number;
}

/**
 * The coach's user message. Stable parts first (brief, interviewer notes) so they form a
 * cacheable prefix; the per-request parts (question, rung, snapshot, events, diff) follow.
 */
export function buildCoachPrompt(input: CoachPromptInputs): CoachUserPrompt {
  const snapshot = buildProcessSnapshot(input.recentEvents, input.manifest);
  const prefix = [
    'CANDIDATE-FACING BRIEF',
    input.brief.trim() || '(empty)',
    '',
    'INTERVIEWER NOTES (hidden — use them to judge, do not read them out)',
    input.notes.trim() || '(none)',
    '',
    '',
  ].join('\n');
  const rest = [
    input.question && input.question.trim()
      ? `The candidate asked: ${JSON.stringify(input.question.trim())}`
      : 'The candidate pressed the coach button with no question.',
    '',
    `TOPIC: ${input.topic}`,
    ...bugSection(input.manifest, input.bug, input.level, input.previousHints),
    '',
    'PROCESS SNAPSHOT',
    formatProcessSnapshot(snapshot),
    '',
    `RECENT EVENT LOG (last ${COACH_RECENT_EVENTS} events)`,
    formatRecentEvents(input.recentEvents, COACH_RECENT_EVENTS),
    '',
    'CURRENT DIFF VS PRISTINE WORKSPACE',
    input.diff.text || '(no diff)',
    '',
    'Reply with one short hint (2-4 sentences) and nothing else. No code blocks, no patches, no file contents.',
  ].join('\n');
  return { prompt: prefix + rest, cachePrefixChars: prefix.length };
}

export function buildCoachUserPrompt(input: CoachPromptInputs): string {
  return buildCoachPrompt(input).prompt;
}
