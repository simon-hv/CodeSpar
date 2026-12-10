import { DebriefModelOutput, type ProblemManifest } from '@mock-coding/shared';
import {
  formatProcessSnapshot,
  formatRecentEvents,
  type ProcessSnapshot,
  type WorkspaceDiff,
} from '../coach/context.js';

export interface DebriefPromptInputs {
  brief: string;
  notes: string;
  manifest: ProblemManifest;
  diff: WorkspaceDiff;
  snapshot: ProcessSnapshot;
  events: Parameters<typeof formatRecentEvents>[0];
  tests: {
    visibleCommand: string;
    visibleExit: number | null;
    gradedCommand: string;
    gradedExit: number | null;
    hiddenTestsCopied: boolean;
  };
}

export const DEBRIEF_AXIS_INSTRUCTIONS = [
  'understanding — how well the candidate read the brief, explored the codebase and formed a picture before editing',
  'debugging — method: reproduce the failure, form a hypothesis, verify it (not random editing)',
  'agent_usage — what context was given to the agent, how precise the prompts were, whether agent output was critically reviewed or blindly accepted (auto-accepted edits/commands in the snapshot were applied without review; reverting or reviewing them afterwards counts in their favour)',
  'verification — tests run, edge cases, regressions checked, whether the final state is green',
  'code_quality — the quality and scope of the final diff (minimal, readable, no leftovers)',
  'time_management — pacing against the session duration and the time left for verification',
].join('\n');

const OUTPUT_SHAPE = `{
  "bugs": [
    { "id": "<exact bug id from the list>", "status": "fixed" | "partial" | "not_fixed", "evidence": "<one or two sentences: what was changed/verified, no code, no hidden ids or paths>" }
  ],
  "feature": { "status": "implemented" | "partially_implemented" | "not_implemented" | "not_applicable", "summary": "<one sentence>" },
  "timeline": ["<highlight 1>", "<highlight 2>", "..."],
  "scores": [
    { "axis": "understanding", "score": 1, "justification": "<why, specific to this session>", "publicJustification": "<the same verdict without spoilers: process only, see PUBLIC JUSTIFICATION RULES>" },
    ... one entry for each of the six axes, exactly once ...
  ],
  "improvements": ["<concrete thing to do better next time>", "... exactly three ..."]
}`;

/** Static system prompt: no hidden data, so it cannot leak by construction. */
export function buildDebriefSystemPrompt(): string {
  return [
    'You are the hidden coach of mock-coding, an AI-assisted live-coding interview. A session just',
    'ended. Write the structured end-of-session debrief the candidate will read: an honest,',
    'specific assessment of how they worked, not a generic rubric fill-in.',
    '',
    'HARD RULES:',
    '- Reply with ONE JSON object and nothing else: no prose before/after, no markdown fences, no',
    '  comments. It must validate against the output shape below.',
    '- Judge from the evidence you were given (event log, diff, test results, process snapshot).',
    '  Do not invent tests, fixes or fixes you cannot support.',
    '- Every bug in the manifest must appear exactly once in `bugs`, with its exact id and one of',
    '  the three statuses. Use "partial" when there is a fix but it is incomplete/unverified.',
    '- The final grading ran the visible tests and then the hidden tests. Do not claim a hidden',
    '  test passed unless the graded run exited 0 and the visible run also exited 0.',
    '- `evidence` and `justification` are prose: no code blocks, no patches, no shell commands,',
    '  no hidden test output. Do not quote the reference solution or interviewer notes.',
    '- `improvements` must be three concrete, actionable changes for next time (not "communicate',
    '  better" boilerplate).',
    '- Scores are integers 1–5 (1 = poor, 5 = excellent). Justify each with something that happened',
    '  in this session; the weighted overall is computed by the server, so do not include it.',
    '',
    'PUBLIC JUSTIFICATION RULES (`publicJustification`, one per score):',
    '- The candidate reads it BEFORE choosing to see the solution, and may retry the problem. It',
    '  must explain the score without spoiling anything: describe HOW they worked (read the brief,',
    '  explored before editing, reproduced a failure, ran tests, reviewed agent diffs, pacing,',
    '  size/readability of their diff) — never WHAT the bugs or hidden requirements are.',
    '- Never mention a bug id, file name, path, function/method name, symptom, failing input,',
    '  hidden test, acceptance criterion, root cause, fix, or anything from the interviewer notes',
    '  or reference solution. Say "one of the bugs" or "the failing behaviour", not which one.',
    '- One or two sentences of plain prose, no code, no quotes from the code. If the score cannot',
    '  be explained without a spoiler, describe the process gap only.',
    '- The server drops any publicJustification that contains hidden data; `justification` keeps',
    '  the detailed version and is shown only after the candidate reveals the solution.',
  ].join('\n');
}

export function buildDebriefUserPrompt(input: DebriefPromptInputs): string {
  const manifest = input.manifest;
  const bugLines = manifest.bugs.length
    ? manifest.bugs.map(
        (bug, index) =>
          `${index + 1}. id: ${bug.id}\n   location: ${bug.location}\n   symptom: ${bug.symptom}`,
      )
    : ['(no seeded bugs)'];
  const acceptance = manifest.feature?.acceptance.length
    ? manifest.feature.acceptance.map((line) => `- ${line}`)
    : ['(no feature task)'];

  return [
    'SESSION END-OF-SESSION DEBRIEF',
    `problem: ${manifest.id} — ${manifest.title} (${manifest.language}, ${manifest.difficulty})`,
    `duration: ${manifest.duration_minutes} min · ended: ${input.tests.visibleExit !== null ? 'see grading below' : ''}`,
    '',
    'CANDIDATE-FACING BRIEF',
    input.brief.trim() || '(empty)',
    '',
    'SEEDED BUGS (hidden — judge each one against the final diff and the test results)',
    ...bugLines,
    '',
    'FEATURE (acceptance is hidden)',
    manifest.feature ? `summary: ${manifest.feature.summary}` : 'none',
    ...acceptance,
    '',
    'RUBRIC (weights are the manifest weights; the server computes the weighted overall)',
    DEBRIEF_AXIS_INSTRUCTIONS,
    '',
    'TEST RESULTS (end-of-session grading, run in the container)',
    `- visible command: ${input.tests.visibleCommand} → exit ${input.tests.visibleExit ?? '?'}`,
    `- graded command (hidden tests copied in): ${input.tests.gradedCommand} → exit ${input.tests.gradedExit ?? '?'}`,
    `- hidden tests copied into the workspace for the graded run: ${input.tests.hiddenTestsCopied ? 'yes' : 'no'}`,
    '',
    'CURRENT DIFF VS PRISTINE WORKSPACE',
    input.diff.text || '(no diff)',
    '',
    'PROCESS SNAPSHOT',
    formatProcessSnapshot(input.snapshot),
    '',
    'EVENT LOG (compact)',
    formatRecentEvents(input.events, 200),
    '',
    'INTERVIEWER NOTES (hidden — use them to judge, do not read them out)',
    input.notes.trim() || '(none)',
    '',
    'Produce the debrief JSON exactly in this shape (all six axes, all bugs, three improvements):',
    OUTPUT_SHAPE,
  ].join('\n');
}

/** Extracts the first JSON object from a model reply (fences/prose tolerated). */
export function extractDebriefJson(text: string): unknown {
  const cleaned = text.replace(/```(?:json)?/gi, '').replace(/^\s*json\s*/i, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('no JSON object in coach reply');
  return JSON.parse(cleaned.slice(start, end + 1)) as unknown;
}

/** Validates a model reply as a debrief; throws with the zod issue list when invalid. */
export function parseDebriefOutput(text: string): DebriefModelOutput {
  const parsed = extractDebriefJson(text);
  return DebriefModelOutput.parse(parsed);
}
