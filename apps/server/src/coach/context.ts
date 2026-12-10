import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { createTwoFilesPatch } from 'diff';
import type { ProblemBug, ProblemManifest, SessionEvent } from '@mock-coding/shared';

/**
 * Everything the coach needs beyond the question: the hidden problem data, the event log as a
 * process snapshot + recent events, and the current diff vs the pristine problem workspace.
 * All of it is server-side; only the resulting hint reaches the browser.
 */

export async function readHiddenText(problemDir: string, relative: string): Promise<string> {
  try {
    return await readFile(path.join(problemDir, relative), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw err;
  }
}

export const readSolutionPatch = (problemDir: string): Promise<string> =>
  readHiddenText(problemDir, 'hidden/solution.patch');

export const readInterviewerNotes = (problemDir: string): Promise<string> =>
  readHiddenText(problemDir, 'hidden/notes.md');

// ---------------------------------------------------------------------------------------------
// Current diff vs the pristine workspace
// ---------------------------------------------------------------------------------------------

export interface DiffFile {
  path: string;
  status: 'modified' | 'added' | 'deleted';
}

export interface WorkspaceDiff {
  text: string;
  truncated: boolean;
  files: DiffFile[];
}

const MAX_FILE_BYTES = 512 * 1024;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '__pycache__', '.venv']);

async function walk(
  dir: string,
  root: string,
  out: Map<string, string>,
  budget: { bytes: number },
): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(root, full).split(path.sep).join('/');
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      await walk(full, root, out, budget);
      continue;
    }
    if (!entry.isFile()) continue;
    if (budget.bytes >= MAX_TOTAL_BYTES) continue;
    try {
      const info = await stat(full);
      if (info.size > MAX_FILE_BYTES) continue;
      const content = await readFile(full, 'utf8');
      budget.bytes += info.size;
      out.set(rel, content);
    } catch {
      // Binary/unreadable: leave it out of the diff rather than dump gibberish.
    }
  }
}

/**
 * Unified diff of the current workspace against the pristine problem `workspace/` (the starting
 * state with the bugs). New/deleted files are included; the text is truncated to keep the coach
 * prompt bounded.
 */
export async function diffWorkspaces(
  pristineDir: string,
  currentDir: string,
  opts: { maxChars?: number } = {},
): Promise<WorkspaceDiff> {
  const maxChars = opts.maxChars ?? 40_000;
  const budget = { bytes: 0 };
  const pristine = new Map<string, string>();
  const current = new Map<string, string>();
  await walk(pristineDir, pristineDir, pristine, budget);
  await walk(currentDir, currentDir, current, budget);

  const files: DiffFile[] = [];
  const chunks: string[] = [];
  let total = 0;
  let truncated = false;

  const all = new Set([...pristine.keys(), ...current.keys()]);
  for (const rel of [...all].sort()) {
    const before = pristine.get(rel) ?? null;
    const after = current.get(rel) ?? null;
    if (before === after) continue;
    const status: DiffFile['status'] =
      after === null ? 'deleted' : before === null ? 'added' : 'modified';
    files.push({ path: rel, status });
    if (total >= maxChars) {
      truncated = true;
      continue;
    }
    const patch = createTwoFilesPatch(
      `a/${rel}`,
      `b/${rel}`,
      before ?? '',
      after ?? '',
      undefined,
      undefined,
      { context: 3 },
    );
    if (total + patch.length > maxChars) {
      chunks.push(patch.slice(0, Math.max(0, maxChars - total)));
      total = maxChars;
      truncated = true;
      continue;
    }
    chunks.push(patch);
    total += patch.length;
  }

  const summary = files.length
    ? `Current diff vs pristine workspace: ${files.length} file(s) changed ` +
      `(${files.filter((f) => f.status === 'modified').length} modified, ` +
      `${files.filter((f) => f.status === 'added').length} added, ` +
      `${files.filter((f) => f.status === 'deleted').length} deleted).` +
      (truncated ? ' (diff truncated)' : '')
    : 'Current diff vs pristine workspace: no changes yet.';

  return {
    text: `${summary}\n${truncated ? `${chunks.join('\n')}\n… (truncated)` : chunks.join('\n')}`,
    truncated,
    files,
  };
}

// ---------------------------------------------------------------------------------------------
// Process snapshot (the coach's "how is this candidate working" view)
// ---------------------------------------------------------------------------------------------

export interface ProcessSnapshot {
  totals: Record<string, number>;
  firstEditAt?: string;
  firstVerificationAt?: string;
  editedBeforeVerifying: boolean;
  fastDiffAcceptances: number;
  fastCommandApprovals: number;
  fastestDecisionMs?: number;
  vagueAgentPrompts: number;
  /** Ask/Agent toggle usage (SPEC §6): prompts per mode, switches, and whether the candidate
   * asked (read-only) before the agent first proposed an edit/command. */
  agentModes: {
    askPrompts: number;
    agentPrompts: number;
    switches: number;
    askedBeforeFirstProposal: boolean;
  };
  /** Auto-accept usage (SPEC §6): toggles ever turned on, what went through unreviewed, and
   * how many agent edits the candidate reverted afterwards. */
  autoAccept: {
    editsEverOn: boolean;
    commandsEverOn: boolean;
    autoAcceptedDiffs: number;
    autoRunCommands: number;
    revertedDiffs: number;
  };
  testRuns: number;
  passingTestRuns: number;
  lastTestRun?: { exitCode: number | null; durationMs: number; at: string };
  filesTouched: string[];
  bugLocationsTouched: string[];
  timeline: string[];
  lastEventAt?: string;
}

const isVerificationEvent = (event: SessionEvent): boolean =>
  event.type === 'run_started' ||
  event.type === 'terminal_command' ||
  (event.type === 'agent_tool_call' && event.tool === 'run_command' && event.output !== undefined);

function clip(value: string, max = 400): string {
  const one = value.replace(/\s+/g, ' ').trim();
  return one.length <= max ? one : `${one.slice(0, max - 1)}…`;
}

/** Candidate-facing names of the agent modes (`chat` = Ask, `edit` = Agent). */
const agentModeLabel = (mode: 'chat' | 'edit'): string => (mode === 'edit' ? 'agent' : 'ask');

/** One log line per event, with the fields the coach cares about (huge diffs trimmed). */
export function compactEvent(event: SessionEvent): string {
  const time = event.ts.slice(11, 19);
  switch (event.type) {
    case 'file_saved':
      return `${time} file_saved ${event.source} ${event.path}${event.created ? ' (created)' : ''}${
        event.diffTruncated ? ' (diff truncated)' : ''
      }`;
    case 'file_changed':
      return `${time} file_changed ${event.path} ${event.kind}`;
    case 'file_opened':
      return `${time} file_opened ${event.path}`;
    case 'brief_opened':
      return `${time} brief_opened`;
    case 'workspace_search': {
      const flags = [
        event.regex && 'regex',
        event.caseSensitive && 'case',
        event.wholeWord && 'word',
      ].filter(Boolean);
      return `${time} search ${JSON.stringify(clip(event.query, 200))}${
        flags.length ? ` (${flags.join(',')})` : ''
      } → ${event.matches} matches in ${event.files} files${event.truncated ? ' (truncated)' : ''}`;
    }
    case 'terminal_command':
      return `${time} terminal ${JSON.stringify(clip(event.line, 200))}${
        event.exitCode !== undefined ? ` exit ${event.exitCode}` : ''
      }`;
    case 'terminal_open':
      return `${time} terminal_open ${event.terminalId}`;
    case 'terminal_close':
      return `${time} terminal_close ${event.terminalId}`;
    case 'run_started':
      return `${time} run_started ${event.command} (${event.commandLine})`;
    case 'run_finished':
      return `${time} run_finished ${event.command} exit ${event.exitCode ?? '?'} in ${event.durationMs}ms${
        event.timedOut ? ' (timeout)' : ''
      }${event.cancelled ? ' (cancelled)' : ''}`;
    case 'agent_prompt':
      return `${time} agent_prompt${event.mode ? ` [${agentModeLabel(event.mode)}]` : ''} ${JSON.stringify(clip(event.text, 300))}${
        event.openFile ? ` open=${event.openFile}` : ''
      }`;
    case 'agent_mode_changed':
      return `${time} agent_mode ${agentModeLabel(event.from)} -> ${agentModeLabel(event.to)}`;
    case 'agent_conversation_reset':
      return `${time} agent_conversation_reset (new conversation: earlier prompts forgotten)`;
    case 'agent_response':
      return `${time} agent_response (${event.text.length} chars)`;
    case 'agent_tool_call':
      return `${time} tool ${event.tool} ${event.isError ? 'ERROR' : ''} input=${JSON.stringify(
        clip(JSON.stringify(event.input) ?? '', 300),
      )}`;
    case 'diff_proposed':
      return `${time} diff_proposed ${event.path}`;
    case 'diff_decided':
      return event.auto
        ? `${time} diff_auto_accepted (applied without review)`
        : `${time} diff_${event.decision} in ${event.decisionMs}ms`;
    case 'diff_reverted':
      return `${time} diff_reverted ${event.path}`;
    case 'command_proposed':
      return `${time} command_proposed ${JSON.stringify(clip(event.command, 200))}`;
    case 'command_decided':
      return event.auto
        ? `${time} command_auto_run (run without approval)`
        : `${time} command_${event.decision} in ${event.decisionMs}ms`;
    case 'agent_auto_accept_changed':
      return `${time} agent_auto_accept edits=${event.edits ? 'on' : 'off'} commands=${event.commands ? 'on' : 'off'}`;
    case 'coach_hint_requested':
      return `${time} coach_requested ${event.question ? JSON.stringify(clip(event.question, 300)) : '(general)'}`;
    case 'coach_hint_given':
      // No topic/bugId here: the coach prompt must not see hidden escalation keys.
      return `${time} coach_hint level=${event.level ?? '?'} source=${
        event.source ?? '?'
      }${event.blocked ? ' (blocked)' : ''}`;
    case 'debrief_tests_run':
      return `${time} debrief_tests ${event.phase} exit ${event.exitCode ?? '?'} in ${event.durationMs}ms`;
    case 'session_start':
      return `${time} session_start`;
    case 'session_end':
      return `${time} session_end ${event.reason}`;
  }
}

export function formatRecentEvents(events: SessionEvent[], limit = 40): string {
  return events.slice(-limit).map(compactEvent).join('\n') || '(no events yet)';
}

/** The bug location path (before any " (function)" suffix), normalized. */
function bugLocation(bug: ProblemBug): string {
  const index = bug.location.indexOf(' (');
  return (index === -1 ? bug.location : bug.location.slice(0, index)).trim().replace(/\\/g, '/');
}

export function bugLocationPaths(manifest: ProblemManifest): string[] {
  return manifest.bugs.map(bugLocation);
}

function pathMatches(filePath: string, location: string): boolean {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.?\//, '');
  const a = norm(filePath);
  const b = norm(location);
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

export function buildProcessSnapshot(
  events: SessionEvent[],
  manifest: ProblemManifest,
): ProcessSnapshot {
  const totals: Record<string, number> = {};
  for (const event of events) totals[event.type] = (totals[event.type] ?? 0) + 1;

  const firstEdit = events.find((e) => e.type === 'file_saved');
  const firstVerification = events.find(isVerificationEvent);
  const filesTouched = new Set<string>();
  for (const event of events) {
    if (event.type === 'file_saved' || event.type === 'file_changed') filesTouched.add(event.path);
  }
  const bugLocationsTouched = manifest.bugs
    .filter((bug) => {
      const location = bugLocation(bug);
      return [...filesTouched].some((file) => pathMatches(file, location));
    })
    .map((bug) => bug.id);

  // Auto-accepted decisions are counted apart: they were never reviewed, not "reviewed fast".
  const fastDiffAcceptances = events.filter(
    (e) =>
      e.type === 'diff_decided' && !e.auto && e.decision === 'accepted' && e.decisionMs < 5_000,
  ).length;
  const fastCommandApprovals = events.filter(
    (e) =>
      e.type === 'command_decided' && !e.auto && e.decision === 'approved' && e.decisionMs < 5_000,
  ).length;
  const decisions = events.filter(
    (e): e is Extract<SessionEvent, { type: 'diff_decided' | 'command_decided' }> =>
      (e.type === 'diff_decided' || e.type === 'command_decided') && !e.auto,
  );
  const autoAccept = {
    editsEverOn: events.some((e) => e.type === 'agent_auto_accept_changed' && e.edits),
    commandsEverOn: events.some((e) => e.type === 'agent_auto_accept_changed' && e.commands),
    autoAcceptedDiffs: events.filter((e) => e.type === 'diff_decided' && e.auto).length,
    autoRunCommands: events.filter((e) => e.type === 'command_decided' && e.auto).length,
    revertedDiffs: events.filter((e) => e.type === 'diff_reverted').length,
  };
  const fastestDecisionMs = decisions.length
    ? Math.min(...decisions.map((e) => e.decisionMs))
    : undefined;

  const vagueAgentPrompts = events.filter(
    (e) =>
      e.type === 'agent_prompt' &&
      e.text.trim().split(/\s+/).length < 8 &&
      e.openFile === undefined,
  ).length;

  const firstProposalIndex = events.findIndex(
    (e) => e.type === 'diff_proposed' || e.type === 'command_proposed',
  );
  const agentModes = {
    askPrompts: events.filter((e) => e.type === 'agent_prompt' && e.mode === 'chat').length,
    agentPrompts: events.filter((e) => e.type === 'agent_prompt' && e.mode === 'edit').length,
    switches: events.filter((e) => e.type === 'agent_mode_changed').length,
    askedBeforeFirstProposal: events.some(
      (e, index) =>
        e.type === 'agent_prompt' &&
        e.mode === 'chat' &&
        (firstProposalIndex === -1 || index < firstProposalIndex),
    ),
  };

  const testRuns = events.filter(
    (e): e is Extract<SessionEvent, { type: 'run_finished' }> =>
      e.type === 'run_finished' && e.command === 'test',
  );
  const passingTestRuns = testRuns.filter((e) => e.exitCode === 0).length;
  const lastTestRun = testRuns.at(-1);

  const timeline: string[] = [];
  const firstSave = events.find((e) => e.type === 'file_saved');
  if (firstSave && firstSave.type === 'file_saved')
    timeline.push(`first save: ${firstSave.path} (${firstSave.source})`);
  const firstFailure = events.find(
    (e): e is Extract<SessionEvent, { type: 'run_finished' }> =>
      e.type === 'run_finished' && e.command === 'test' && e.exitCode !== 0,
  );
  if (firstFailure && firstFailure.type === 'run_finished')
    timeline.push(`first failing test run: exit ${firstFailure.exitCode ?? '?'}`);
  const firstGreenAfterFailure = (() => {
    if (!firstFailure) return undefined;
    const start = events.indexOf(firstFailure);
    return events.find(
      (e, index) =>
        index > start && e.type === 'run_finished' && e.command === 'test' && e.exitCode === 0,
    );
  })();
  if (firstGreenAfterFailure && firstGreenAfterFailure.type === 'run_finished')
    timeline.push('first green test run after a failure');
  const firstDecision = decisions[0];
  if (
    firstDecision &&
    (firstDecision.type === 'diff_decided' || firstDecision.type === 'command_decided')
  )
    timeline.push(
      `first decision: ${firstDecision.type === 'diff_decided' ? 'diff' : 'command'} ${firstDecision.decision} in ${firstDecision.decisionMs}ms`,
    );
  if (events.some((e) => e.type === 'agent_prompt'))
    timeline.push("first message to the candidate's agent");

  return {
    totals,
    firstEditAt: firstEdit && firstEdit.type === 'file_saved' ? firstEdit.ts : undefined,
    firstVerificationAt: firstVerification?.ts,
    editedBeforeVerifying: Boolean(
      firstEdit && firstVerification && firstEdit.ts < firstVerification.ts,
    ),
    fastDiffAcceptances,
    fastCommandApprovals,
    fastestDecisionMs,
    vagueAgentPrompts,
    agentModes,
    autoAccept,
    testRuns: testRuns.length,
    passingTestRuns,
    lastTestRun:
      lastTestRun && lastTestRun.type === 'run_finished'
        ? { exitCode: lastTestRun.exitCode, durationMs: lastTestRun.durationMs, at: lastTestRun.ts }
        : undefined,
    filesTouched: [...filesTouched].sort(),
    bugLocationsTouched,
    timeline: timeline.slice(0, 6),
    lastEventAt: events.at(-1)?.ts,
  };
}

/** The PROCESS SNAPSHOT block shown to the coach. */
export function formatProcessSnapshot(snapshot: ProcessSnapshot): string {
  const interesting = Object.entries(snapshot.totals)
    .filter(([, count]) => count > 0)
    .map(([type, count]) => `${type}: ${count}`)
    .join(', ');
  const lines = [
    `events: ${Object.values(snapshot.totals).reduce((a, b) => a + b, 0)} (${interesting})`,
    `edited before verifying: ${snapshot.editedBeforeVerifying ? 'YES' : 'no'}` +
      (snapshot.firstEditAt ? ` (first edit ${snapshot.firstEditAt})` : '') +
      (snapshot.firstVerificationAt ? `; first verification ${snapshot.firstVerificationAt}` : ''),
    `fast acceptances: ${snapshot.fastDiffAcceptances} diff(s) accepted in < 5 s` +
      (snapshot.fastestDecisionMs !== undefined
        ? ` (fastest ${snapshot.fastestDecisionMs} ms)`
        : '') +
      `; ${snapshot.fastCommandApprovals} command(s) approved in < 5 s`,
    `vague agent prompts (< 8 words, no open file): ${snapshot.vagueAgentPrompts}`,
    `agent modes: ${snapshot.agentModes.askPrompts} Ask (read-only) prompt(s), ${snapshot.agentModes.agentPrompts} Agent prompt(s), ${snapshot.agentModes.switches} switch(es); asked before the first proposed edit/command: ${snapshot.agentModes.askedBeforeFirstProposal ? 'yes' : 'no'}`,
    `auto-accept: edits ${snapshot.autoAccept.editsEverOn ? 'turned ON' : 'never on'}, commands ${snapshot.autoAccept.commandsEverOn ? 'turned ON' : 'never on'}; ${snapshot.autoAccept.autoAcceptedDiffs} diff(s) applied without review, ${snapshot.autoAccept.autoRunCommands} command(s) run without approval, ${snapshot.autoAccept.revertedDiffs} agent edit(s) reverted`,
    `test runs: ${snapshot.testRuns} (${snapshot.passingTestRuns} passing)` +
      (snapshot.lastTestRun
        ? `; last ${snapshot.lastTestRun.exitCode === 0 ? 'passed' : 'failed'} (${snapshot.lastTestRun.durationMs} ms) at ${snapshot.lastTestRun.at}`
        : ''),
    `files touched: ${snapshot.filesTouched.length}${snapshot.filesTouched.length ? ` (${snapshot.filesTouched.slice(0, 8).join(', ')}${snapshot.filesTouched.length > 8 ? ', …' : ''})` : ''}`,
    `bug locations touched: ${snapshot.bugLocationsTouched.length}${snapshot.bugLocationsTouched.length ? ` (${snapshot.bugLocationsTouched.join(', ')})` : ''}`,
    `timeline: ${snapshot.timeline.join('; ') || '(nothing yet)'}`,
  ];
  return lines.join('\n');
}

/** A short private note for the observer, built from the new events + the running snapshot. */
export function buildObserverNote(newEvents: SessionEvent[], snapshot: ProcessSnapshot): string {
  const counts: Record<string, number> = {};
  for (const event of newEvents) counts[event.type] = (counts[event.type] ?? 0) + 1;
  const parts = [
    `${newEvents.length} new event(s): ${Object.entries(counts)
      .map(([t, n]) => `${t} ×${n}`)
      .join(', ')}.`,
  ];
  if (snapshot.editedBeforeVerifying)
    parts.push('The first edit came before any test/command run.');
  if (snapshot.fastDiffAcceptances > 0 || snapshot.fastCommandApprovals > 0)
    parts.push(
      `${snapshot.fastDiffAcceptances} diff(s) and ${snapshot.fastCommandApprovals} command(s) were approved in under 5 s.`,
    );
  if (snapshot.autoAccept.autoAcceptedDiffs > 0 || snapshot.autoAccept.autoRunCommands > 0)
    parts.push(
      `Auto-accept: ${snapshot.autoAccept.autoAcceptedDiffs} diff(s) applied and ${snapshot.autoAccept.autoRunCommands} command(s) run without review (${snapshot.autoAccept.revertedDiffs} reverted).`,
    );
  if (snapshot.vagueAgentPrompts > 0)
    parts.push(`${snapshot.vagueAgentPrompts} very short agent prompt(s) with no open file.`);
  if (snapshot.lastTestRun)
    parts.push(
      `Last test run: ${snapshot.lastTestRun.exitCode === 0 ? 'passed' : 'failed'} (${snapshot.lastTestRun.durationMs} ms).`,
    );
  if (snapshot.bugLocationsTouched.length > 0)
    parts.push(
      `The candidate has touched ${snapshot.bugLocationsTouched.length} file(s) that hide a bug.`,
    );
  if (newEvents.some((e) => e.type === 'coach_hint_given'))
    parts.push('The candidate used the coach; see the hint log.');
  return parts.join(' ');
}
