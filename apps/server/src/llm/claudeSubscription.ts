import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { CompletionRequest, LlmProvider } from './provider.js';

/**
 * Claude subscription through the Claude Agent SDK, using the `claude` CLI login on the host.
 * Plain completion: every built-in tool is disabled, no MCP servers, no project settings, a
 * single turn, run from an empty scratch dir so it can't touch the repo.
 */
export class ClaudeSubscriptionProvider implements LlmProvider {
  readonly name = 'claude-subscription';

  constructor(private readonly model?: string) {}

  async complete(req: CompletionRequest): Promise<string> {
    const cwd = path.join(tmpdir(), 'mock-coding-llm');
    await mkdir(cwd, { recursive: true });
    const abortController = new AbortController();
    const onAbort = () => abortController.abort();
    req.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const q = query({
        prompt: req.prompt,
        options: {
          systemPrompt: req.system,
          tools: [],
          mcpServers: {},
          strictMcpConfig: true,
          settingSources: [],
          maxTurns: 1,
          persistSession: false,
          cwd,
          abortController,
          ...(this.model ? { model: this.model } : {}),
          env: {
            ...process.env,
            // Generated packages are long: allow big single replies.
            CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(req.maxTokens ?? 64_000),
          },
        },
      });
      for await (const message of q) {
        if (message.type !== 'result') continue;
        if (message.subtype === 'success') {
          if (message.stop_reason === 'max_tokens') {
            throw new Error('model reply truncated (max output tokens reached)');
          }
          return message.result;
        }
        throw new Error(`claude subscription call failed (${message.subtype})`);
      }
      throw new Error('claude subscription call ended without a result');
    } finally {
      req.signal?.removeEventListener('abort', onAbort);
    }
  }
}
