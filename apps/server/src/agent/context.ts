import type { AgentPanelMode, OpenFileContext } from '@mock-coding/shared';

/**
 * The agent's context (SPEC §6): the public brief + the currently open file, plus the candidate's
 * message. `buildSystemPrompt` never receives the manifest: bugs, hints, `feature.acceptance`,
 * rubric and `hidden/` are not parameters here, so they cannot leak. `api-key.test.ts` guards
 * this with a fixture whose hidden values carry a canary.
 */
export interface BuildSystemInput {
  brief: string;
  mode: AgentPanelMode;
}

/** Ask mode answers like an everyday assistant, but only what was asked (SPEC §6 Modes). */
const ASK_MODE = [
  'Read-only: you may list/read/search files and answer, but you cannot propose edits or run commands.',
  'This is a timed live-coding exercise and you are an everyday "Ask" assistant: answer the question, not the whole problem.',
  '- Answer exactly what was asked, as briefly as the question allows (often 1-5 sentences). No preamble, no restating the question, no summary at the end.',
  '- Do not volunteer the full solution, fixes for things they did not ask about, extra next steps, or code they did not request. A short snippet is fine when it is the clearest way to answer.',
  '- If the candidate explicitly asks for the code, the fix or the solution, give it.',
  '- If they ask you to change something, show the change briefly and tell them they can apply it themselves or switch the panel to Agent mode.',
  '- Only read the files you need to answer.',
].join('\n');

const AGENT_MODE =
  'You may propose file edits and shell commands. The candidate reviews every edit as a diff and must Accept it (it is then applied) or Reject it (nothing changes). Every command must be approved before it runs in the session container.';

export function buildSystemPrompt({ brief, mode }: BuildSystemInput): string {
  return [
    "You are the candidate's coding assistant inside mock-coding, an AI-assisted live-coding interview.",
    'You are not the interviewer and you do not know the hidden grading data; you only know what the candidate can see.',
    '',
    `MODE: ${mode === 'edit' ? 'Agent' : 'Ask'}. ${mode === 'edit' ? AGENT_MODE : ASK_MODE}`,
    'The candidate can switch between Ask and Agent mode between messages; the mode above is the one for this message.',
    '',
    'Tools (all of them operate only on the session workspace):',
    '- list_files: list files/directories under a path (skips node_modules and build noise).',
    '- read_file: read a UTF-8 text file.',
    '- grep: regex search over file contents with context lines.',
    ...(mode === 'edit'
      ? [
          '- propose_edit: propose a file change as a diff for the candidate to accept/reject.',
          '- run_command: ask to run a shell command in the container; the candidate must approve it.',
        ]
      : []),
    'The workspace (/workspace) is a git repo with one `baseline` commit of the starting code: `git diff` shows every change since the start (yours and the candidate\'s); `.git` is not reachable through the file tools.',
    '',
    'Rules:',
    '- Ground every claim in the brief, the open file or a tool result. Do not invent APIs or file contents.',
    '- Do not touch anything outside the session workspace: no host paths, no hidden tests, no reference solutions, no secrets.',
    '- Never claim an edit was applied unless the candidate accepted the diff.',
    mode === 'edit'
      ? '- Be concise: brief reasoning, then the next concrete step or tool call.'
      : '- Be concise.',
    '- If the task is ambiguous or the brief is missing information, ask the candidate instead of guessing at hidden requirements.',
    '',
    'PROBLEM BRIEF (candidate-facing):',
    '<brief>',
    brief.trim() || '(empty)',
    '</brief>',
  ].join('\n');
}

/** Open-file content inlined in a prompt (≈ 10k tokens); the model reads the rest on demand. */
export const MAX_OPEN_FILE_CHARS = 40_000;

export interface BuildUserInput {
  text: string;
  openFile?: OpenFileContext;
  /**
   * The model already saw this exact open file earlier in the conversation (providers that
   * resume it): only its path is sent again, not its content.
   */
  openFileUnchanged?: boolean;
}

export function buildUserPrompt({ text, openFile, openFileUnchanged }: BuildUserInput): string {
  const parts: string[] = [];
  if (openFile && openFileUnchanged) {
    parts.push(
      `The candidate still has ${openFile.path} open, unchanged since you last saw it in this conversation.`,
      '',
    );
  } else if (openFile) {
    const truncated = openFile.content.length > MAX_OPEN_FILE_CHARS;
    parts.push(
      `The candidate currently has this file open (you can read it with read_file if needed):`,
      `### ${openFile.path}`,
      '```',
      truncated ? openFile.content.slice(0, MAX_OPEN_FILE_CHARS) : openFile.content,
      '```',
      ...(truncated
        ? [
            `[open file truncated: showing ${MAX_OPEN_FILE_CHARS} of ${openFile.content.length} characters; use read_file for the rest]`,
          ]
        : []),
      '',
    );
  }
  parts.push(`Candidate: ${text.trim()}`);
  return parts.join('\n');
}
