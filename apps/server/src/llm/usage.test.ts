import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { coachUserContent } from '../coach/api-key.js';
import { isolatedSdkOptions, subscriptionEnv } from './sdkIsolation.js';
import { addUsage, emptyUsage, fromAnthropicUsage, fromOpenAiUsage, recordUsage } from './usage.js';

describe('token usage helpers', () => {
  it('maps Anthropic and OpenAI usage objects and sums them', () => {
    const a = fromAnthropicUsage({
      input_tokens: 3,
      output_tokens: 7,
      cache_creation_input_tokens: 100,
      cache_read_input_tokens: 900,
    });
    const b = fromOpenAiUsage({
      prompt_tokens: 50,
      completion_tokens: 5,
      prompt_tokens_details: { cached_tokens: 40 },
      cost: 0.001,
    });
    expect(b).toEqual({
      calls: 1,
      inputTokens: 10,
      outputTokens: 5,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 40,
      costUsd: 0.001,
    });
    expect(addUsage(addUsage(emptyUsage(), a), b)).toEqual({
      calls: 2,
      inputTokens: 13,
      outputTokens: 12,
      cacheCreationInputTokens: 100,
      cacheReadInputTokens: 940,
      costUsd: 0.001,
    });
    expect(fromAnthropicUsage(undefined)).toMatchObject({ calls: 1, inputTokens: 0 });
  });

  it('appends one private line per request to usage.jsonl', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'mock-coding-usage-'));
    try {
      const logged: object[] = [];
      const logger = { info: (obj: object) => logged.push(obj) };
      const record = {
        kind: 'coach' as const,
        provider: 'anthropic-api',
        model: 'claude-sonnet-5',
        ok: true,
        durationMs: 12,
        promptChars: { system: 10, prompt: 20 },
        usage: fromAnthropicUsage({ input_tokens: 1 }),
      };
      await recordUsage(dir, record, logger);
      await recordUsage(dir, { ...record, ok: false }, logger);
      const lines = (await readFile(path.join(dir, 'usage.jsonl'), 'utf8')).trim().split('\n');
      expect(lines).toHaveLength(2);
      expect(JSON.parse(lines[0]!)).toMatchObject({ kind: 'coach', ok: true, usage: { calls: 1 } });
      expect((await stat(path.join(dir, 'usage.jsonl'))).mode & 0o777).toBe(0o600);
      expect(logged).toHaveLength(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('Agent SDK isolation (subscription)', () => {
  it('loads no host settings, no foreign MCP servers and no claude.ai connectors', () => {
    expect(isolatedSdkOptions()).toEqual({
      settingSources: [],
      strictMcpConfig: true,
      settings: { disableClaudeAiConnectors: true },
    });
  });

  it('never passes an ambient API key to the CLI', () => {
    const before = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = 'sk-ant-ambient';
    try {
      const env = subscriptionEnv();
      expect(env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe('false');
    } finally {
      if (before === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = before;
    }
  });
});

describe('coach prompt caching (API key)', () => {
  it('splits the stable prefix into a cached block', () => {
    expect(coachUserContent({ prompt: 'abcdef', cachePrefixChars: 2 })).toEqual([
      { type: 'text', text: 'ab', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: 'cdef' },
    ]);
    expect(coachUserContent({ prompt: 'abcdef' })).toBe('abcdef');
    expect(coachUserContent({ prompt: 'abcdef', cachePrefixChars: 6 })).toBe('abcdef');
  });
});
