import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentServerMessage } from '@codespar/shared';
import { createOpenRouterAgentProvider } from '../agent/openrouter.js';
import { ApprovalHub, type ToolHost } from '../agent/tools.js';
import { createCoachOpenRouterProvider } from '../coach/openrouter.js';
import type { ContainerBackend } from '../sessions/backend.js';
import {
  chatCompletion,
  clearModelsCache,
  filterToolModels,
  listToolModels,
  OpenRouterProvider,
} from './openrouter.js';

const KEY = 'sk-or-v1-UNIT-TEST-KEY-0123456789abcdef';

/** SSE response; the body is split mid-line to exercise the line buffer. */
function sse(chunks: unknown[], opts: { comment?: boolean } = {}): Response {
  const text =
    (opts.comment ? ': OPENROUTER PROCESSING\n\n' : '') +
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') +
    'data: [DONE]\n\n';
  const bytes = new TextEncoder().encode(text);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

interface Call {
  url: string;
  init: RequestInit;
  body: Record<string, unknown>;
}

function mockFetch(responses: (() => Response)[]) {
  const calls: Call[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({
      url,
      init: init ?? {},
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
    });
    const next = responses.shift();
    if (!next) throw new Error(`unexpected fetch ${url}`);
    return next();
  }) as typeof fetch;
  return { fn, calls };
}

const text = (content: string, finish?: string) => ({
  choices: [{ delta: { content }, finish_reason: finish ?? null }],
});

describe('chatCompletion', () => {
  it('streams text and reassembles tool calls by index', async () => {
    const { fn, calls } = mockFetch([
      () =>
        sse(
          [
            text('Let me '),
            text('look.'),
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: 'call_a', function: { name: 'read_', arguments: '{"pa' } },
                    ],
                  },
                },
              ],
            },
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, function: { name: 'file', arguments: 'th":"src/a.ts"}' } },
                      { index: 1, id: 'call_b', function: { name: 'grep', arguments: '{bad' } },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            },
          ],
          { comment: true },
        ),
    ]);
    const deltas: string[] = [];
    const res = await chatCompletion(
      { apiKey: KEY, model: 'vendor/model', fetch: fn },
      {
        system: 'sys',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [{ name: 'read_file', description: 'Read', parameters: { type: 'object' } }],
        maxTokens: 100,
        onText: (d) => deltas.push(d),
      },
    );
    expect(deltas.join('')).toBe('Let me look.');
    expect(res).toEqual({
      text: 'Let me look.',
      finishReason: 'tool_calls',
      toolCalls: [
        { id: 'call_a', name: 'read_file', input: { path: 'src/a.ts' } },
        { id: 'call_b', name: 'grep', input: {} },
      ],
    });

    const [call] = calls;
    expect(call?.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect((call?.init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    // App attribution points at the project, never at the user's own deployment.
    expect(call?.init.headers).toMatchObject({
      'HTTP-Referer': 'https://github.com/simon-hv/CodeSpar',
      'X-Title': 'CodeSpar',
    });
    expect(call?.body).toMatchObject({
      model: 'vendor/model',
      stream: true,
      max_tokens: 100,
      tool_choice: 'auto',
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hi' },
      ],
      tools: [
        {
          type: 'function',
          function: { name: 'read_file', description: 'Read', parameters: { type: 'object' } },
        },
      ],
    });
  });

  it('redacts the key from HTTP and stream errors', async () => {
    const { fn } = mockFetch([
      () =>
        new Response(JSON.stringify({ error: { message: `Invalid key ${KEY}` } }), {
          status: 401,
        }),
      () => sse([{ error: { message: `upstream echoed ${KEY}` } }]),
    ]);
    const opts = { apiKey: KEY, model: 'vendor/model', fetch: fn };
    const req = { system: 's', messages: [{ role: 'user' as const, content: 'x' }] };
    const first = await chatCompletion(opts, req).catch((e: Error) => e);
    expect(first).toBeInstanceOf(Error);
    expect((first as Error).message).toContain('401');
    expect((first as Error).message).not.toContain(KEY);
    const second = await chatCompletion(opts, req).catch((e: Error) => e);
    expect((second as Error).message).toContain('upstream echoed [redacted]');
  });
});

// ---------------------------------------------------------------- agent loop

const fakeBackend: ContainerBackend = {
  buildImage: async () => 'fake',
  start: async () => 'fake',
  remove: async () => undefined,
  isRunning: async () => true,
  listSessionContainers: async () => [],
  execStream: async (_c, _cmd, _env, onOutput) => {
    onOutput('ok\n');
    return { done: Promise.resolve(0) };
  },
  execTty: async () => {
    throw new Error('not used');
  },
  killRun: async () => undefined,
};

describe('OpenRouter agent provider', () => {
  let tmp: string;
  beforeAll(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'codespar-or-'));
    await writeFile(path.join(tmp, 'notes.txt'), 'hello from the workspace\n');
  });
  afterAll(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  it('runs tool calls through executeTool and sends results back as tool messages', async () => {
    const { fn, calls } = mockFetch([
      () =>
        sse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_1',
                      function: { name: 'read_file', arguments: '{"path":"notes.txt"}' },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          },
        ]),
      () => sse([text('The file says hello.', 'stop')]),
    ]);
    const emitted: AgentServerMessage[] = [];
    const host: ToolHost = {
      sessionId: 's',
      workspaceDir: tmp,
      containerId: 'fake',
      backend: fakeBackend,
      mode: 'chat',
      emit: (m) => emitted.push(m),
      logEvent: async () => ({}),
      writeFile: async () => ({ size: 0 }),
      approvals: new ApprovalHub(),
    };
    const provider = createOpenRouterAgentProvider({
      apiKey: KEY,
      model: 'vendor/model',
      fetch: fn,
    });
    const result = await provider.streamTurn({
      prompt: 'What is in notes.txt?',
      system: 'You are an assistant.',
      model: 'vendor/model',
      host,
      signal: new AbortController().signal,
    });

    expect(result).toMatchObject({ text: 'The file says hello.', stopReason: 'end_turn' });
    // One usage entry per hop (zeros when the stream carries no usage chunk).
    expect(result.usage?.calls).toBe(2);
    // Ask (chat) mode: only the three read tool schemas are offered (JSON Schema from zod).
    const tools = calls[0]?.body.tools as { function: { name: string } }[];
    expect(tools.map((t) => t.function.name)).toEqual(['list_files', 'read_file', 'grep']);
    // Second request replays the assistant tool call and the tool result.
    const messages = calls[1]?.body.messages as Record<string, unknown>[];
    expect(messages[2]).toMatchObject({
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'read_file', arguments: '{"path":"notes.txt"}' },
        },
      ],
    });
    expect(messages[3]).toMatchObject({ role: 'tool', tool_call_id: 'call_1' });
    expect(String(messages[3]?.content)).toContain('hello from the workspace');
    expect(emitted.some((m) => m.type === 'tool_result' && !m.isError)).toBe(true);
    expect(
      emitted.filter((m) => m.type === 'text').map((m) => m.type === 'text' && m.delta),
    ).toEqual(['The file says hello.']);
  });
});

// ---------------------------------------------------------------- coach + generator

describe('OpenRouter coach and generator providers', () => {
  beforeEach(() => clearModelsCache());

  it('coach sends no tools and returns plain text', async () => {
    const { fn, calls } = mockFetch([() => sse([text('Reproduce it first.', 'stop')])]);
    const coach = createCoachOpenRouterProvider({ apiKey: KEY, model: 'vendor/model', fetch: fn });
    const reply = await coach.stream({
      system: 'coach',
      prompt: 'hint?',
      signal: new AbortController().signal,
    });
    expect(reply).toBe('Reproduce it first.');
    expect(calls[0]?.body.tools).toBeUndefined();
  });

  it('generator clamps max_tokens to the model cap and rejects truncated replies', async () => {
    const catalog = {
      data: [
        {
          id: 'vendor/model',
          name: 'Vendor: Model',
          supported_parameters: ['tools'],
          top_provider: { max_completion_tokens: 16_000 },
        },
      ],
    };
    const { fn, calls } = mockFetch([
      () => new Response(JSON.stringify(catalog)),
      () => sse([text('{"ok":true}', 'stop')]),
      () => sse([text('{"cut', 'length')]),
    ]);
    const provider = new OpenRouterProvider({ apiKey: KEY, model: 'vendor/model', fetch: fn });
    expect(await provider.complete({ system: 's', prompt: 'p', maxTokens: 64_000 })).toBe(
      '{"ok":true}',
    );
    expect(calls[1]?.body.max_tokens).toBe(16_000);
    await expect(
      provider.complete({ system: 's', prompt: 'p', maxTokens: 64_000 }),
    ).rejects.toThrow(/truncated/);
  });
});

describe('model catalog', () => {
  beforeEach(() => clearModelsCache());

  const catalog = {
    data: [
      {
        id: 'b/tools',
        name: 'B Tools',
        context_length: 200000,
        supported_parameters: ['tools', 'max_tokens'],
        pricing: { prompt: '0.000003', completion: '0.000015' },
        architecture: { output_modalities: ['text'] },
      },
      { id: 'a/no-tools', name: 'No tools', supported_parameters: ['max_tokens'] },
      { id: 'b/tools:batch', name: 'Batch', supported_parameters: ['tools'] },
      {
        id: 'c/image-only',
        name: 'Image',
        supported_parameters: ['tools'],
        architecture: { output_modalities: ['image'] },
      },
      { id: 'a/tools', supported_parameters: ['tools'] },
    ],
  };

  it('keeps tool-calling text models only, sorted, with prices per million tokens', () => {
    expect(filterToolModels(catalog)).toEqual([
      { id: 'a/tools', name: 'a/tools' },
      {
        id: 'b/tools',
        name: 'B Tools',
        contextLength: 200000,
        promptPricePerM: 3,
        completionPricePerM: 15,
      },
    ]);
    expect(filterToolModels({ nope: true })).toEqual([]);
  });

  it('is cached, refreshable, and serves stale data on failure', async () => {
    const { fn, calls } = mockFetch([
      () => new Response(JSON.stringify(catalog)),
      () => new Response('down', { status: 503 }),
    ]);
    const first = await listToolModels({ fetch: fn, now: 0 });
    expect(await listToolModels({ fetch: fn, now: 1000 })).toBe(first);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain('/models?supported_parameters=tools');
    // Unauthenticated public endpoint: no key is sent.
    expect(JSON.stringify(calls[0]?.init.headers)).not.toContain('Bearer');
    expect(await listToolModels({ fetch: fn, refresh: true, now: 2000 })).toEqual(first);
    expect(calls).toHaveLength(2);
  });

  it('throws when nothing is cached', async () => {
    const { fn } = mockFetch([() => new Response('down', { status: 503 })]);
    await expect(listToolModels({ fetch: fn })).rejects.toThrow(/503/);
  });
});
