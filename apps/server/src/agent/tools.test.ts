import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentServerMessage, SessionEventBody } from '@mock-coding/shared';
import type { ContainerBackend } from '../sessions/backend.js';
import { writeWorkspaceFile } from '../sessions/paths.js';
import { ApprovalHub, executeTool, toolBaseName, toolsForMode, type ToolHost } from './tools.js';

let tmp: string;
let workspace: string;

const fakeBackend: ContainerBackend = {
  buildImage: async () => 'fake',
  start: async () => 'fake-container',
  remove: async () => undefined,
  isRunning: async () => true,
  listSessionContainers: async () => [],
  execStream: async (_containerId, _cmd, env, onOutput) => {
    const command = env.find((e) => e.startsWith('MC_CMD='))?.slice(7) ?? '';
    if (command === 'exit 3') {
      onOutput('boom\n');
      return { done: Promise.resolve(3) };
    }
    onOutput(`ran: ${command}\n`);
    return { done: Promise.resolve(0) };
  },
  execTty: async () => {
    throw new Error('not used');
  },
  killRun: async () => undefined,
};

function makeHost(opts: { mode?: 'chat' | 'edit'; backend?: ContainerBackend } = {}) {
  const hub = new ApprovalHub();
  const emitted: AgentServerMessage[] = [];
  const events: SessionEventBody[] = [];
  const host: ToolHost = {
    sessionId: 'test-session',
    workspaceDir: workspace,
    containerId: 'fake-container',
    backend: opts.backend ?? fakeBackend,
    mode: opts.mode ?? 'edit',
    emit: (msg) => emitted.push(msg),
    logEvent: async (body) => {
      events.push(body);
      return body;
    },
    writeFile: async (rel, content) => {
      const res = await writeWorkspaceFile(workspace, rel, content);
      return { size: res.size };
    },
    approvals: hub,
  };
  return { host, hub, emitted, events };
}

async function waitFor<T>(fn: () => T | undefined, ms = 2000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = fn();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function approveProposal(
  hub: ApprovalHub,
  emitted: AgentServerMessage[],
  decision: 'approved' | 'rejected' = 'approved',
) {
  const proposal = await waitFor(() => emitted.find((m) => m.type === 'proposal'));
  if (proposal.type !== 'proposal') throw new Error('no proposal');
  const decided = hub.decide(proposal.proposalId, decision);
  expect(decided).not.toBeNull();
  return proposal;
}

beforeAll(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'mock-coding-tools-'));
  workspace = path.join(tmp, 'workspace');
  await mkdir(workspace, { recursive: true });
  await writeWorkspaceFile(workspace, 'src/a.ts', 'const a = 1;\nconst b = 2;\n');
  await writeWorkspaceFile(workspace, 'src/b.ts', 'const b = 3;\n');
  await writeFile(path.join(tmp, 'secret.txt'), 'TOP SECRET\n');
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('agent tools', () => {
  it('lists, reads and greps the workspace', async () => {
    const { host } = makeHost();
    const list = await executeTool(host, 'list_files', { path: 'src' });
    expect(list.isError).toBe(false);
    expect(list.text).toContain('src/a.ts');
    expect(list.text).toContain('src/b.ts');

    const read = await executeTool(host, 'read_file', { path: 'src/a.ts' });
    expect(read.isError).toBe(false);
    expect(read.text).toContain('const a = 1;');

    const grep = await executeTool(host, 'grep', { pattern: 'const b', path: 'src', context: 1 });
    expect(grep.isError).toBe(false);
    expect(grep.text).toContain('src/a.ts:2:const b = 2;');
    expect(grep.text).toContain('src/b.ts:1:const b = 3;');

    // "." is the workspace root, not an invalid path.
    const rootList = await executeTool(host, 'list_files', { path: '.' });
    expect(rootList.isError).toBe(false);
    expect(rootList.text).toContain('src/a.ts');
    const rootGrep = await executeTool(host, 'grep', { pattern: 'const b', path: '.' });
    expect(rootGrep.isError).toBe(false);
    expect(rootGrep.text).toContain('src/a.ts:2');
  });

  it('refuses traversal and symlinks outside the workspace', async () => {
    const { host } = makeHost();
    const traversal = await executeTool(host, 'read_file', { path: '../secret.txt' });
    expect(traversal.isError).toBe(true);
    expect(traversal.text).not.toContain('TOP SECRET');

    await symlink(path.join(tmp, 'secret.txt'), path.join(workspace, 'link.txt'));
    const link = await executeTool(host, 'read_file', { path: 'link.txt' });
    expect(link.isError).toBe(true);
    expect(link.text).not.toContain('TOP SECRET');
  });

  it('proposes an edit, waits for the candidate and applies it on accept', async () => {
    const { host, hub, emitted, events } = makeHost();
    const promise = executeTool(host, 'propose_edit', {
      path: 'src/a.ts',
      oldString: 'const a = 1;',
      newString: 'const a = 10;',
    });
    const proposal = await approveProposal(hub, emitted);
    expect(proposal.type === 'proposal' && proposal.path).toBe('src/a.ts');
    if (proposal.type !== 'proposal') return;
    expect(proposal.newContent).toContain('const a = 10;');
    expect(proposal.diff).toContain('-const a = 1;');

    const result = await promise;
    expect(result.isError).toBe(false);
    expect(await readFile(path.join(workspace, 'src/a.ts'), 'utf8')).toContain('const a = 10;');

    const proposed = events.find(
      (e) => e.type === 'diff_proposed' && e.proposalId === proposal.proposalId,
    );
    const decided = events.find(
      (e) => e.type === 'diff_decided' && e.proposalId === proposal.proposalId,
    );
    expect(proposed).toBeTruthy();
    expect(decided?.type === 'diff_decided' && decided.decision).toBe('accepted');
    expect(decided?.type === 'diff_decided' && decided.decisionMs).toBeGreaterThanOrEqual(0);
  });

  it('applies nothing on rejection', async () => {
    const { host, hub, emitted } = makeHost();
    const before = await readFile(path.join(workspace, 'src/b.ts'), 'utf8');
    const promise = executeTool(host, 'propose_edit', {
      path: 'src/b.ts',
      content: 'const b = 999;\n',
    });
    const proposal = await approveProposal(hub, emitted, 'rejected');
    const result = await promise;
    expect(result.isError).toBe(false);
    expect(result.text).toContain('rejected');
    expect(await readFile(path.join(workspace, 'src/b.ts'), 'utf8')).toBe(before);
    expect(proposal.type === 'proposal' && proposal.proposalId).toBeTruthy();
  });

  it('is read-only in Ask (chat) mode for edits and commands', async () => {
    const { host, hub, emitted } = makeHost({ mode: 'chat' });
    const edit = await executeTool(host, 'propose_edit', { path: 'src/a.ts', content: 'x' });
    expect(edit.isError).toBe(false);
    expect(edit.text).toContain('Ask mode');
    expect(emitted.some((m) => m.type === 'proposal')).toBe(false);
    expect(hub.pendingCount).toBe(0);

    const cmd = await executeTool(host, 'run_command', { command: 'rm -rf /' });
    expect(cmd.isError).toBe(false);
    expect(cmd.text).toContain('Ask mode');
    expect(emitted.some((m) => m.type === 'proposal')).toBe(false);
  });

  it('runs approved commands in the container and reports the exit code', async () => {
    const { host, hub, emitted, events } = makeHost();
    const promise = executeTool(host, 'run_command', { command: 'echo hello' });
    const proposal = await approveProposal(hub, emitted);
    expect(proposal.type === 'proposal' && proposal.command).toBe('echo hello');
    const result = await promise;
    expect(result.isError).toBe(false);
    expect(result.text).toContain('ran: echo hello');
    expect(result.text).toContain('[exit code 0');
    expect(events.some((e) => e.type === 'command_proposed')).toBe(true);
    expect(
      events.some(
        (e) => e.type === 'command_decided' && e.decision === 'approved' && e.decisionMs >= 0,
      ),
    ).toBe(true);
  });

  it('does not run a rejected command', async () => {
    let calls = 0;
    const backend: ContainerBackend = {
      ...fakeBackend,
      execStream: async (...args) => {
        calls++;
        return fakeBackend.execStream(...args);
      },
    };
    const { host, hub, emitted } = makeHost({ backend });
    const promise = executeTool(host, 'run_command', { command: 'rm -rf /' });
    await approveProposal(hub, emitted, 'rejected');
    const result = await promise;
    expect(result.text).toContain('rejected');
    expect(calls).toBe(0);
  });

  it('reports a non-zero exit code', async () => {
    const { host, hub, emitted } = makeHost();
    const promise = executeTool(host, 'run_command', { command: 'exit 3' });
    await approveProposal(hub, emitted);
    const result = await promise;
    expect(result.isError).toBe(true);
    expect(result.text).toContain('[exit code 3');
  });

  it('strips the MCP prefix and knows the five tools', () => {
    expect(toolBaseName('mcp__workspace__read_file')).toBe('read_file');
    expect(toolBaseName('run_command')).toBe('run_command');
    expect(toolBaseName('bash')).toBeNull();
  });

  it('only advertises read tools in Ask mode', () => {
    expect(toolsForMode('chat')).toEqual(['list_files', 'read_file', 'grep']);
    expect(toolsForMode('edit')).toEqual(expect.arrayContaining(['propose_edit', 'run_command']));
  });
});
