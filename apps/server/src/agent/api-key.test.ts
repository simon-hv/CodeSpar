import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolHost } from './tools.js';
import { ApprovalHub } from './tools.js';
import { createApiKeyProvider } from './api-key.js';
import { writeWorkspaceFile } from '../sessions/paths.js';

const CANARY = 'CANARY_HIDDEN_9c1e';

function sse(events: Array<{ event: string; data: unknown }>): string {
  return events.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join('');
}

const messageStart = (content: unknown[]) => ({
  type: 'message_start',
  message: {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    content,
    model: 'claude-sonnet-5',
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 1 },
  },
});

const textEvent = (text: string) =>
  sse([
    { event: 'message_start', data: messageStart([]) },
    {
      event: 'content_block_start',
      data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    },
    ...text.split('').map((char) => ({
      event: 'content_block_delta',
      data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: char } },
    })),
    { event: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
    { event: 'message_stop', data: { type: 'message_stop' } },
  ]);

const toolUseEvent = (input: unknown) =>
  sse([
    { event: 'message_start', data: messageStart([]) },
    {
      event: 'content_block_start',
      data: {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: {} },
      },
    },
    {
      event: 'content_block_delta',
      data: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
      },
    },
    { event: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
    { event: 'message_stop', data: { type: 'message_stop' } },
  ]);

type CapturedTool = { name: string; input_schema?: unknown };
type CapturedRequest = {
  url: string;
  body: {
    model?: string;
    system?: string;
    messages: Array<{ role: 'user' | 'assistant'; content: string | unknown[] }>;
    tools: CapturedTool[];
  };
};
type ContentBlock = {
  type: string;
  text?: string;
  name?: string;
  id?: string;
  input?: unknown;
  content?: unknown;
  tool_use_id?: string;
};
type Message = { role: 'user' | 'assistant'; content: string | ContentBlock[] };

let tmp: string;
let workspace: string;
let requests: CapturedRequest[];

function makeHost(): ToolHost {
  const hub = new ApprovalHub();
  return {
    sessionId: 'api-test',
    workspaceDir: workspace,
    containerId: 'fake',
    backend: {
      buildImage: async () => 'fake',
      start: async () => 'fake',
      remove: async () => undefined,
      isRunning: async () => true,
      listSessionContainers: async () => [],
      execStream: async (_c, _cmd, env, onOutput) => {
        onOutput(`ran ${env.find((e) => e.startsWith('MC_CMD='))?.slice(7)}\n`);
        return { done: Promise.resolve(0) };
      },
      execTty: async () => {
        throw new Error('not used');
      },
      killRun: async () => undefined,
    },
    mode: 'edit',
    emit: () => undefined,
    logEvent: async () => ({}),
    writeFile: async (rel, content) => {
      const res = await writeWorkspaceFile(workspace, rel, content);
      return { size: res.size };
    },
    approvals: hub,
  };
}

beforeAll(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'mock-coding-api-provider-'));
  workspace = path.join(tmp, 'workspace');
  await mkdir(workspace, { recursive: true });
  await writeFile(path.join(workspace, 'a.ts'), 'const answer = 42;\n');
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  requests = [];
  const fetchMock = vi.fn(async (url: unknown, init: { body: string }) => {
    requests.push({ url: String(url), body: JSON.parse(init.body) as CapturedRequest['body'] });
    const body = requests.length > 1 ? textEvent('Done reading.') : toolUseEvent({ path: 'a.ts' });
    return new Response(body, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
});

describe('API-key provider', () => {
  it('sends the five tools and the public context, loops a tool call, and streams text', async () => {
    const host = makeHost();
    const provider = createApiKeyProvider('sk-ant-test', 'claude-sonnet-5');
    const result = await provider.streamTurn({
      prompt: 'Candidate: what is in a.ts?',
      system: 'You are a test assistant. Brief: public brief only.',
      model: 'claude-sonnet-5',
      host,
      signal: new AbortController().signal,
    });

    expect(result.text).toBe('Done reading.');
    expect(requests).toHaveLength(2);
    expect(requests[0]!.url).toContain('api.anthropic.com');

    const toolNames = requests[0]!.body.tools.map((t) => t.name).sort();
    expect(toolNames).toEqual(['grep', 'list_files', 'propose_edit', 'read_file', 'run_command']);
    expect(JSON.stringify(requests[0]!.body.system)).not.toContain(CANARY);
    expect(JSON.stringify(requests[0]!.body.system)).toContain('public brief only');
    // Prompt caching: the system prompt (and the tools before it) is a cache breakpoint …
    expect(requests[0]!.body.system).toEqual([
      expect.objectContaining({ type: 'text', cache_control: { type: 'ephemeral' } }),
    ]);
    // … and so is the last block of the latest message, on every hop.
    expect(requests[0]!.body.messages[0]!.content).toEqual([
      {
        type: 'text',
        text: 'Candidate: what is in a.ts?',
        cache_control: { type: 'ephemeral' },
      },
    ]);
    const secondBody = requests[1]!.body.messages as Message[];
    const breakpoints = JSON.stringify(secondBody).split('"cache_control"').length - 1;
    expect(breakpoints).toBe(1);
    const lastBlocks = secondBody.at(-1)!.content as ContentBlock[];
    expect(lastBlocks.at(-1)).toMatchObject({
      type: 'tool_result',
      cache_control: { type: 'ephemeral' },
    });
    // Usage of both hops is summed for the usage log.
    expect(result.usage?.calls).toBe(2);

    // The second request carries the tool_result for the first call.
    const firstMessages = requests[0]!.body.messages as Message[];
    const secondMessages = requests[1]!.body.messages as Message[];
    const toolResult = secondMessages.find(
      (m) =>
        m.role === 'user' &&
        Array.isArray(m.content) &&
        m.content.some((b) => b.type === 'tool_result'),
    );
    expect(toolResult).toBeTruthy();
    const blocks = toolResult!.content as ContentBlock[];
    const block = blocks.find(
      (b): b is ContentBlock & { tool_use_id: string; content: string } =>
        b.type === 'tool_result' && typeof b.tool_use_id === 'string',
    );
    expect(block?.tool_use_id).toBe('toolu_1');
    expect(block?.content).toContain('const answer = 42;');
    expect(JSON.stringify(firstMessages[0]!.content)).toContain('Candidate: what is in a.ts?');
    // Earlier messages are replayed as-is (no stale cache breakpoint).
    expect(secondMessages[0]!.content).toBe('Candidate: what is in a.ts?');
  });
});
