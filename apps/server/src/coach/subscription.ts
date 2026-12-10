import { query, type Options } from '@anthropic-ai/claude-agent-sdk';
import type { CoachProvider, CoachTurnInput } from './provider.js';
import { isolatedSdkOptions, subscriptionEnv } from '../llm/sdkIsolation.js';
import { fromAnthropicUsage } from '../llm/usage.js';

/**
 * Coach provider for the Claude subscription (SPEC §7). Runs the logged-in `claude` CLI through
 * the Agent SDK, but with `tools: []`, no MCP servers and no resume: the coach has no file or
 * shell access and keeps one short, independent exchange per hint.
 */
export function createCoachSubscriptionProvider(opts: {
  model: string | undefined;
  cwd: string;
}): CoachProvider {
  return {
    id: 'claude-subscription',
    async stream(input: CoachTurnInput): Promise<string> {
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      input.signal.addEventListener('abort', onAbort, { once: true });

      const options: Options = {
        cwd: opts.cwd,
        systemPrompt: { type: 'custom', prompt: input.system },
        tools: [],
        // No host settings/plugins/claude.ai connectors (llm/sdkIsolation.ts).
        ...isolatedSdkOptions(),
        mcpServers: {},
        // One independent exchange per hint: no transcript to keep on disk.
        persistSession: false,
        permissionMode: 'bypassPermissions',
        includePartialMessages: true,
        abortController: controller,
        // Never let an ambient API key override the subscription login.
        env: subscriptionEnv(),
        ...(opts.model ? { model: opts.model } : {}),
      };

      let streamed = '';
      let collected = '';
      let sawStream = false;
      try {
        for await (const message of query({ prompt: input.prompt, options })) {
          if (message.type === 'stream_event') {
            const event = (
              message as {
                event?: { type?: string; delta?: { type?: string; text?: string } };
              }
            ).event;
            if (event?.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
              const delta = event.delta.text ?? '';
              if (delta) {
                sawStream = true;
                streamed += delta;
              }
            }
          } else if (message.type === 'assistant') {
            for (const block of message.message.content) {
              if (block.type === 'text') collected += block.text;
            }
          } else if (message.type === 'result') {
            input.onUsage?.(
              fromAnthropicUsage(message.usage, message.num_turns, message.total_cost_usd),
            );
            if (message.subtype === 'success') continue;
            const error = (message as { errors?: { message?: string }[] }).errors?.[0]?.message;
            throw new Error(error || `Coach agent session ended (${message.subtype})`);
          }
        }
      } finally {
        input.signal.removeEventListener('abort', onAbort);
      }

      const text = sawStream ? streamed : collected;
      if (!text.trim()) throw new Error('Coach model returned an empty reply');
      return text;
    },
  };
}
