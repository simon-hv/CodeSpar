import type { AgentPanelMode, OpenFileContext } from '@mock-coding/shared';

/**
 * The agent's context (SPEC §6): the public brief + the currently open file, plus the candidate's
 * message. `buildSystemPrompt` never receives the manifest: bugs, hints, `feature.acceptance`,
 * rubric and `hidden/` are not parameters here, so they cannot leak. `agent-leak.test.ts` guards
 * this with a fixture whose hidden values carry a canary.
 */
export interface BuildSystemInput {
  brief: string;
  mode: AgentPanelMode;
}

export function buildSystemPrompt({ brief, mode }: BuildSystemInput): string {
  return [
    "You are the candidate's coding assistant inside mock-coding, an AI-assisted live-coding interview.",
    'You are not the interviewer and you do not know the hidden grading data; you only know what the candidate can see.',
    '',
    `MODE: ${mode === 'edit' ? 'Agent' : 'Ask'}. ${
      mode === 'edit'
        ? 'You may propose file edits and shell commands. The candidate reviews every edit as a diff and must Accept it (it is then applied) or Reject it (nothing changes). Every command must be approved before it runs in the session container.'
        : 'Read-only: you may list/read/search files and answer, but you cannot propose edits or run commands. If the candidate asks you to change something, explain the change (snippets are fine) and tell them they can apply it themselves or switch the panel to Agent mode.'
    }`,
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
    '',
    'Rules:',
    '- Ground every claim in the brief, the open file or a tool result. Do not invent APIs or file contents.',
    '- Do not touch anything outside the session workspace: no host paths, no hidden tests, no reference solutions, no secrets.',
    '- Never claim an edit was applied unless the candidate accepted the diff.',
    '- Be concise: brief reasoning, then the next concrete step or tool call.',
    '- If the task is ambiguous or the brief is missing information, ask the candidate instead of guessing at hidden requirements.',
    '',
    'PROBLEM BRIEF (candidate-facing):',
    '<brief>',
    brief.trim() || '(empty)',
    '</brief>',
  ].join('\n');
}

export interface BuildUserInput {
  text: string;
  openFile?: OpenFileContext;
}

export function buildUserPrompt({ text, openFile }: BuildUserInput): string {
  const parts: string[] = [];
  if (openFile) {
    parts.push(
      `The candidate currently has this file open (you can read it with read_file if needed):`,
      `### ${openFile.path}`,
      '```',
      openFile.content,
      '```',
      '',
    );
  }
  parts.push(`Candidate: ${text.trim()}`);
  return parts.join('\n');
}
