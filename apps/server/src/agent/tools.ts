import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type {
  AgentAutoAccept,
  AgentPanelMode,
  AgentServerMessage,
  SessionEventBody,
} from '@mock-coding/shared';
import {
  MAX_FILE_BYTES,
  readWorkspaceFile,
  resolveInWorkspace,
  walkWorkspaceFiles,
} from '../sessions/paths.js';
import { killRun, runWrapper } from '../sessions/container.js';
import type { ContainerBackend } from '../sessions/backend.js';
import { fileDiff } from '../sessions/eventLog.js';

/**
 * SPEC §6 tools. Both providers execute the *same* implementations here:
 *  - API key: the server sends these tool schemas to the Messages API and runs the calls.
 *  - Claude subscription: the same tools are exposed as an in-process MCP server (the SDK's
 *    `tools: []` disables the CLI's built-in tools, so the model cannot reach the host or the
 *    container except through these).
 *
 * File tools read the session workspace from the host. That directory is the same bind mount the
 * container sees at /workspace, and every path is resolved with the same symlink- and traversal-
 * safe helpers as the file API. Shell commands run inside the container.
 */

export const TOOL_NAMES = [
  'list_files',
  'read_file',
  'grep',
  'propose_edit',
  'run_command',
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

const READ_TOOLS: readonly ToolName[] = ['list_files', 'read_file', 'grep'];

/**
 * Tool output caps (SPEC §6 "Token usage"): every tool result stays in the model's context for
 * the rest of the turn (and, with the subscription, for the rest of the session), so a single
 * huge read or test log is paid again on every following call.
 */
export const READ_FILE_DEFAULT_CHARS = 60_000;
export const GREP_MAX_OUTPUT_CHARS = 40_000;
/** run_command: the start (command echo, first errors) and the end (summary, exit) of the log. */
export const COMMAND_OUTPUT_HEAD_CHARS = 4_000;
export const COMMAND_OUTPUT_TAIL_CHARS = 12_000;

/**
 * Tools advertised to the model for a turn. Ask (`chat`) only sees the read tools, so the model
 * answers instead of attempting edits; `executeTool` still refuses write tools outside `edit`.
 */
export function toolsForMode(mode: AgentPanelMode): readonly ToolName[] {
  return mode === 'edit' ? TOOL_NAMES : READ_TOOLS;
}

export const TOOL_DESCRIPTIONS: Record<ToolName, string> = {
  list_files:
    'List files and directories under a workspace path. Returns one line per entry: "d <path>/" or "f <path> (<bytes> bytes)". Ignores node_modules, .git, build output and other noise directories. Use it to orient yourself before reading.',
  read_file:
    'Read a UTF-8 text file from the workspace and return its content. At most 60 000 characters (or maxBytes) are returned; larger files are truncated with a note.',
  grep: 'Search file contents with a regular expression. Returns matching lines as path:line:text, with up to "context" surrounding lines. Skips node_modules, .git and other ignored directories, symlinks and binary files.',
  propose_edit:
    'Propose a change to a workspace file. The candidate sees a diff and must Accept it (the edit is applied) or Reject it (nothing changes). Provide either the full new "content", or a unique "oldString" plus the "newString" to replace. Available in edit mode only.',
  run_command:
    'Ask to run a shell command inside the session container (the workspace is mounted at /workspace). The candidate must approve the command before it runs. Prefer narrow, read-only or fast commands; long commands should be split. Available in edit mode only.',
};

const listFilesSchema = z.object({
  path: z.string().min(1).max(1024).default('.'),
  limit: z.number().int().min(1).max(2000).default(500),
});
const readFileSchema = z.object({
  path: z.string().min(1).max(1024),
  maxBytes: z.number().int().min(1).max(MAX_FILE_BYTES).default(READ_FILE_DEFAULT_CHARS),
});
const grepSchema = z.object({
  pattern: z.string().min(1).max(500),
  path: z.string().min(1).max(1024).default('.'),
  context: z.number().int().min(0).max(20).default(0),
  caseSensitive: z.boolean().default(false),
  maxMatches: z.number().int().min(1).max(500).default(100),
});
const proposeEditSchema = z.object({
  path: z.string().min(1).max(1024),
  content: z.string().max(MAX_FILE_BYTES).optional(),
  oldString: z.string().min(1).max(MAX_FILE_BYTES).optional(),
  newString: z.string().max(MAX_FILE_BYTES).optional(),
});
const runCommandSchema = z.object({
  command: z.string().min(1).max(4000),
  timeoutSecs: z.number().int().min(1).max(600).default(120),
});

export const toolSchemas: Record<ToolName, z.ZodTypeAny> = {
  list_files: listFilesSchema,
  read_file: readFileSchema,
  grep: grepSchema,
  propose_edit: proposeEditSchema,
  run_command: runCommandSchema,
};

/** JSON Schema for the API-key provider (zod → JSON Schema, no manual duplication). */
export function toolInputSchema(name: ToolName): Record<string, unknown> {
  return z.toJSONSchema(toolSchemas[name]) as Record<string, unknown>;
}

export interface ToolResult {
  text: string;
  isError: boolean;
}

export interface ToolHost {
  sessionId: string;
  workspaceDir: string;
  containerId: string;
  backend: ContainerBackend;
  mode: AgentPanelMode;
  emit: (msg: AgentServerMessage) => void;
  logEvent: (body: SessionEventBody) => Promise<unknown>;
  /** Applies an accepted diff through the session file API (logs file_saved/source=agent). */
  writeFile: (rel: string, content: string) => Promise<{ size: number }>;
  /** True while an end/debrief seals the workspace (hidden tests are being graded). */
  isSealed?: () => boolean;
  approvals: ApprovalHub;
  /** Current auto-accept toggles, read at each proposal (absent = both off). */
  autoAccept?: () => AgentAutoAccept;
  /** An agent edit was written: remember it so the candidate can Revert it later. */
  onEditApplied?: (edit: AppliedEdit) => void;
}

export interface AppliedEdit {
  proposalId: string;
  path: string;
  /** null = the agent created the file. */
  oldContent: string | null;
  newContent: string;
}

export class ToolFailure extends Error {
  constructor(
    message: string,
    readonly options: { isError?: boolean } = {},
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------- approvals

export interface ApprovalDecision {
  decision: 'approved' | 'rejected';
  decisionMs: number;
  timedOut: boolean;
}

const APPROVAL_TIMEOUT_MS = 10 * 60_000;

/**
 * A proposal is pending until the candidate decides in the UI (or the 10-minute timeout fires).
 * The promise resolves inside the agent loop, so the agent waits for the candidate and then
 * continues — the UI sees the proposal card while the model is blocked.
 */
export class ApprovalHub {
  private pending = new Map<
    string,
    { createdAt: number; timer: NodeJS.Timeout; resolve: (d: ApprovalDecision) => void }
  >();

  request(opts: {
    proposalId: string;
    timeoutMs?: number;
    emitProposal: () => void;
  }): Promise<ApprovalDecision> {
    if (this.pending.has(opts.proposalId))
      return Promise.reject(new Error(`duplicate proposal ${opts.proposalId}`));
    const createdAt = Date.now();
    return new Promise<ApprovalDecision>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(opts.proposalId);
        resolve({ decision: 'rejected', decisionMs: Date.now() - createdAt, timedOut: true });
      }, opts.timeoutMs ?? APPROVAL_TIMEOUT_MS);
      timer.unref?.();
      this.pending.set(opts.proposalId, { createdAt, timer, resolve });
      opts.emitProposal();
    });
  }

  /** Called by the WebSocket when the candidate clicks Accept/Reject. Null if unknown/resolved. */
  decide(proposalId: string, decision: 'approved' | 'rejected'): ApprovalDecision | null {
    const pending = this.pending.get(proposalId);
    if (!pending) return null;
    clearTimeout(pending.timer);
    this.pending.delete(proposalId);
    const result: ApprovalDecision = {
      decision,
      decisionMs: Date.now() - pending.createdAt,
      timedOut: false,
    };
    pending.resolve(result);
    return result;
  }

  rejectAll(): void {
    for (const [id, pending] of [...this.pending]) {
      clearTimeout(pending.timer);
      this.pending.delete(id);
      pending.resolve({ decision: 'rejected', decisionMs: 0, timedOut: true });
      void id;
    }
  }

  get pendingCount(): number {
    return this.pending.size;
  }
}

// ---------------------------------------------------------------- helpers

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function toolBaseName(name: string): ToolName | null {
  const base = name.startsWith('mcp__') ? (name.split('__').pop() ?? name) : name;
  return (TOOL_NAMES as readonly string[]).includes(base) ? (base as ToolName) : null;
}

function truncated(text: string, max: number, note: string): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n\n[${note}: showing ${max} of ${text.length} characters]`;
}

/** Keeps the first `head` and last `tail` characters, with a note in between. Exported for tests. */
export function headTail(text: string, head: number, tail: number): string {
  if (text.length <= head + tail) return text;
  const omitted = text.length - head - tail;
  return `${text.slice(0, head)}\n\n[… ${omitted} characters of output omitted …]\n\n${text.slice(-tail)}`;
}

function isNotFound(err: unknown): boolean {
  return (err as { statusCode?: number }).statusCode === 404;
}

async function listWorkspaceDir(host: ToolHost, rel: string, limit: number): Promise<string> {
  const target = await resolveInWorkspace(host.workspaceDir, rel);
  if (!target.exists) throw new ToolFailure(`path not found: ${rel}`);
  if (!target.isDir) return `f ${target.rel} (file — use read_file to read it)`;
  const lines: string[] = [];
  const complete = await walkWorkspaceFiles(host.workspaceDir, target.abs, lines, limit);
  if (lines.length === 0) return `empty directory: ${target.rel}`;
  lines.push('');
  if (!complete) lines.push(`… truncated at ${limit} entries`);
  return lines.join('\n');
}

async function grepWorkspace(host: ToolHost, args: z.infer<typeof grepSchema>): Promise<string> {
  const target = await resolveInWorkspace(host.workspaceDir, args.path);
  if (!target.exists) throw new ToolFailure(`path not found: ${args.path}`);
  const files: string[] = [];
  let limited = false;
  if (target.isDir) {
    limited = !(await walkWorkspaceFiles(host.workspaceDir, target.abs, files, 2000));
  } else {
    files.push(target.rel);
  }

  let regex: RegExp;
  try {
    regex = new RegExp(args.pattern, args.caseSensitive ? '' : 'i');
  } catch {
    throw new ToolFailure(`invalid regular expression: ${args.pattern}`);
  }

  const lines: string[] = [];
  let matches = 0;
  let truncated = false;
  let outputChars = 0;
  const push = (line: string) => {
    if (outputChars + line.length > GREP_MAX_OUTPUT_CHARS) {
      truncated = true;
      return false;
    }
    lines.push(line);
    outputChars += line.length + 1;
    return true;
  };

  for (const file of files) {
    if (matches >= args.maxMatches || truncated) break;
    let content: string;
    try {
      // Same symlink-refusing, O_NOFOLLOW reader as the file API (a file can be swapped for a
      // symlink between the walk and the read).
      content = (await readWorkspaceFile(host.workspaceDir, file)).content;
    } catch {
      continue; // unreadable/binary/too large: skip rather than fail the whole search
    }
    const fileLines = content.split('\n');
    const hits: number[] = [];
    fileLines.forEach((line, i) => {
      regex.lastIndex = 0;
      if (regex.test(line)) hits.push(i);
    });
    if (hits.length === 0) continue;
    const from = Math.max(0, hits[0]! - args.context);
    const to = Math.min(fileLines.length - 1, hits[hits.length - 1]! + args.context);
    for (let i = from; i <= to; i++) {
      if (matches >= args.maxMatches || truncated) break;
      const isHit = hits.includes(i);
      if (!push(`${file}${isHit ? ':' : '-'}${i + 1}:${fileLines[i]}`)) break;
      if (isHit) matches++;
    }
  }

  if (lines.length === 0) return `no matches for ${JSON.stringify(args.pattern)} in ${args.path}`;
  if (truncated) lines.push('… truncated (match/char limit reached)');
  if (limited) lines.push('… search limited to the first 2000 files');
  return lines.join('\n');
}

async function proposeEdit(
  host: ToolHost,
  args: z.infer<typeof proposeEditSchema>,
): Promise<ToolResult> {
  if (host.mode !== 'edit') {
    return {
      text: 'propose_edit is unavailable in Ask mode: the agent can only list/read/search files. The candidate can switch the panel to Agent mode (if the problem allows it) to let you propose edits.',
      isError: false,
    };
  }
  const rel = args.path;
  let oldContent: string | null;
  try {
    oldContent = (await readWorkspaceFile(host.workspaceDir, rel)).content;
  } catch (err) {
    if (isNotFound(err)) oldContent = null;
    else {
      const code = (err as { statusCode?: number }).statusCode;
      if (code === 413 || code === 415)
        throw new ToolFailure(`cannot propose an edit for ${rel}: file is too large or binary`);
      throw new ToolFailure(`cannot read ${rel}: ${message(err)}`);
    }
  }

  let next: string;
  if (args.content !== undefined) {
    next = args.content;
  } else if (args.oldString !== undefined && args.newString !== undefined) {
    const old = oldContent ?? '';
    const first = old.indexOf(args.oldString);
    if (first < 0) throw new ToolFailure(`oldString not found in ${rel}`);
    if (old.indexOf(args.oldString, first + 1) >= 0)
      throw new ToolFailure(`oldString occurs more than once in ${rel}; make it unique`);
    next = old.slice(0, first) + args.newString + old.slice(first + args.oldString.length);
  } else {
    throw new ToolFailure(
      'provide either "content" (the full new file) or "oldString" plus "newString"',
    );
  }
  if (next === oldContent) throw new ToolFailure(`the proposal does not change ${rel}`);
  if (Buffer.byteLength(next) > MAX_FILE_BYTES)
    throw new ToolFailure(`the proposed ${rel} is larger than the workspace limit`);

  const { diff } = fileDiff(rel, oldContent, next);
  const proposalId = randomBytes(12).toString('hex');
  await host.logEvent({ type: 'diff_proposed', proposalId, path: rel, diff });

  if (host.autoAccept?.().edits) {
    // Auto-accept: apply now, still show the diff (with Revert) and log it as `auto`.
    host.emit({
      type: 'proposal',
      proposalId,
      kind: 'diff',
      path: rel,
      diff,
      oldContent: oldContent ?? '',
      newContent: next,
      autoAccepted: true,
    });
    try {
      const res = await host.writeFile(rel, next);
      host.onEditApplied?.({ proposalId, path: rel, oldContent, newContent: next });
      host.emit({
        type: 'approval_resolved',
        proposalId,
        decision: 'approved',
        decisionMs: 0,
        autoAccepted: true,
      });
      await host.logEvent({
        type: 'diff_decided',
        proposalId,
        decision: 'accepted',
        decisionMs: 0,
        auto: true,
      });
      return {
        text: `Edit applied to ${rel} (${res.size} bytes) — auto-accepted: the candidate has not reviewed it yet and may revert it.`,
        isError: false,
      };
    } catch (err) {
      host.emit({ type: 'approval_resolved', proposalId, decision: 'rejected', decisionMs: 0 });
      return { text: `Applying the edit to ${rel} failed: ${message(err)}`, isError: true };
    }
  }

  const decision = await host.approvals.request({
    proposalId,
    emitProposal: () =>
      host.emit({
        type: 'proposal',
        proposalId,
        kind: 'diff',
        path: rel,
        diff,
        oldContent: oldContent ?? '',
        newContent: next,
      }),
  });
  host.emit({
    type: 'approval_resolved',
    proposalId,
    decision: decision.decision,
    decisionMs: decision.decisionMs,
    timedOut: decision.timedOut,
  });
  await host.logEvent({
    type: 'diff_decided',
    proposalId,
    decision: decision.decision === 'approved' ? 'accepted' : 'rejected',
    decisionMs: decision.decisionMs,
  });
  if (decision.decision === 'rejected') {
    return {
      text: `The candidate rejected the edit to ${rel}${decision.timedOut ? ' (timed out)' : ''}. Nothing was changed.`,
      isError: false,
    };
  }
  try {
    const res = await host.writeFile(rel, next);
    host.onEditApplied?.({ proposalId, path: rel, oldContent, newContent: next });
    return { text: `Edit applied to ${rel} (${res.size} bytes).`, isError: false };
  } catch (err) {
    return {
      text: `The candidate accepted the edit but applying it failed: ${message(err)}`,
      isError: true,
    };
  }
}

async function runCommand(
  host: ToolHost,
  args: z.infer<typeof runCommandSchema>,
  callId: string,
): Promise<ToolResult> {
  if (host.mode !== 'edit') {
    return {
      text: 'run_command is unavailable in Ask mode. The candidate can switch the panel to Agent mode (if the problem allows it) to let you run commands.',
      isError: false,
    };
  }
  const proposalId = randomBytes(12).toString('hex');
  await host.logEvent({ type: 'command_proposed', proposalId, command: args.command });
  const auto = host.autoAccept?.().commands === true;
  let decision: ApprovalDecision;
  if (auto) {
    // Auto-run: shown in the chat (and logged as `auto`), no approval round-trip.
    host.emit({
      type: 'proposal',
      proposalId,
      kind: 'command',
      command: args.command,
      autoAccepted: true,
    });
    decision = { decision: 'approved', decisionMs: 0, timedOut: false };
  } else {
    decision = await host.approvals.request({
      proposalId,
      emitProposal: () =>
        host.emit({ type: 'proposal', proposalId, kind: 'command', command: args.command }),
    });
  }
  host.emit({
    type: 'approval_resolved',
    proposalId,
    decision: decision.decision,
    decisionMs: decision.decisionMs,
    timedOut: decision.timedOut,
    ...(auto ? { autoAccepted: true } : {}),
  });
  await host.logEvent({
    type: 'command_decided',
    proposalId,
    decision: decision.decision,
    decisionMs: decision.decisionMs,
    ...(auto ? { auto: true } : {}),
  });
  if (decision.decision === 'rejected') {
    return {
      text: `The candidate rejected the command: ${args.command}${decision.timedOut ? ' (timed out)' : ''}. Nothing was run.`,
      isError: false,
    };
  }

  const runId = randomBytes(8).toString('hex');
  const chunks: string[] = [];
  let total = 0;
  const started = Date.now();
  let killed = false;
  const timer = setTimeout(() => {
    killed = true;
    void killRun(host.containerId, runId);
  }, args.timeoutSecs * 1000);
  timer.unref?.();
  try {
    const handle = await host.backend.execStream(
      host.containerId,
      runWrapper(runId),
      [`MC_CMD=${args.command}`, 'CI=1', 'HOME=/tmp', 'TERM=dumb'],
      (chunk) => {
        chunks.push(chunk);
        total += chunk.length;
        if (total <= 200_000) host.emit({ type: 'tool_output', callId, chunk });
      },
    );
    const exitCode = await handle.done;
    const durationMs = Date.now() - started;
    const output = chunks.join('');
    const tail = headTail(output, COMMAND_OUTPUT_HEAD_CHARS, COMMAND_OUTPUT_TAIL_CHARS);
    return {
      text: `${tail}\n\n[exit code ${exitCode ?? '?'} · ${(durationMs / 1000).toFixed(1)}s${killed ? ' · timed out/killed' : ''}]`,
      isError: exitCode !== 0,
    };
  } catch (err) {
    return { text: `command failed to run: ${message(err)}`, isError: true };
  } finally {
    clearTimeout(timer);
  }
}

async function runTool(
  host: ToolHost,
  tool: ToolName,
  args: unknown,
  callId: string,
): Promise<ToolResult> {
  switch (tool) {
    case 'list_files': {
      const parsed = listFilesSchema.parse(args);
      return { text: await listWorkspaceDir(host, parsed.path, parsed.limit), isError: false };
    }
    case 'read_file': {
      const parsed = readFileSchema.parse(args);
      const file = await readWorkspaceFile(host.workspaceDir, parsed.path);
      return { text: truncated(file.content, parsed.maxBytes, 'file truncated'), isError: false };
    }
    case 'grep':
      return { text: await grepWorkspace(host, grepSchema.parse(args)), isError: false };
    case 'propose_edit':
      return proposeEdit(host, proposeEditSchema.parse(args));
    case 'run_command':
      return runCommand(host, runCommandSchema.parse(args), callId);
  }
}

/** Executes one tool call, emitting tool_call / tool_output / tool_result and logging it. */
export async function executeTool(
  host: ToolHost,
  rawName: string,
  rawInput: unknown,
): Promise<ToolResult> {
  const tool = toolBaseName(rawName);
  const callId = randomBytes(12).toString('hex');
  // The workspace is sealed while an end/debrief grades: no tool (even in an in-flight turn) may
  // touch the hidden tests that are copied in for grading.
  if (host.isSealed?.()) {
    return {
      text: 'The session is being ended; the agent is no longer available.',
      isError: true,
    };
  }
  host.emit({
    type: 'tool_call',
    callId,
    tool: tool ?? rawName,
    input: rawInput,
    state: 'running',
  });
  const finish = async (result: ToolResult) => {
    host.emit({ type: 'tool_result', callId, output: result.text, isError: result.isError });
    void host.logEvent({
      type: 'agent_tool_call',
      callId,
      tool: tool ?? rawName,
      input: rawInput,
      output: result.text.slice(0, 20_000),
      isError: result.isError,
    });
    return result;
  };

  if (!tool) {
    return finish({
      text: `Unknown tool "${rawName}". Available: ${TOOL_NAMES.join(', ')}`,
      isError: true,
    });
  }
  try {
    const parsed = toolSchemas[tool].safeParse(rawInput);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
        .join('; ');
      return finish({ text: `invalid arguments for ${tool} — ${detail}`, isError: true });
    }
    return finish(await runTool(host, tool, parsed.data, callId));
  } catch (err) {
    if (err instanceof ToolFailure) {
      return finish({ text: err.message, isError: err.options.isError ?? true });
    }
    return finish({ text: `tool failed: ${message(err)}`, isError: true });
  }
}
