import Anthropic from '@anthropic-ai/sdk';
import { TOOL_DESCRIPTIONS, executeTool, toolInputSchema, toolsForMode } from './tools.js';
import type { AgentProvider, AgentTurnInput, AgentTurnResult } from './provider.js';
import { addUsage, emptyUsage, fromAnthropicUsage } from '../llm/usage.js';

const MAX_HOPS = 24;

type StreamParams = Parameters<Anthropic['messages']['stream']>[0];
type MessageParam = StreamParams['messages'][number];
type ToolsParam = StreamParams['tools'];
type SystemParam = StreamParams['system'];

const EPHEMERAL = { type: 'ephemeral' } as const;

/**
 * The messages of one hop with a single prompt-cache breakpoint on the last block of the last
 * message. With the breakpoint on the system prompt (which also caches the tool schemas before
 * it), each hop of the tool loop reads the previous hops from the cache instead of paying the
 * full input price again (2 of the 4 breakpoints the API allows). Exported for tests.
 */
export function withCacheBreakpoint(messages: MessageParam[]): MessageParam[] {
  return messages.map((message, index) => {
    if (index !== messages.length - 1) return message;
    const blocks =
      typeof message.content === 'string'
        ? [{ type: 'text' as const, text: message.content }]
        : message.content;
    if (blocks.length === 0) return message;
    return {
      ...message,
      content: blocks.map((block, i) =>
        i === blocks.length - 1 ? { ...block, cache_control: EPHEMERAL } : block,
      ),
    } as MessageParam;
  });
}

/**
 * Anthropic Messages API provider (SPEC §6). The server sends the tool schemas of the turn's
 * mode and executes the tool calls itself; each result goes back as a tool_result turn.
 * Streaming text deltas are forwarded to the client over the WebSocket. The stable prefixes
 * (tools + system, then the conversation so far) are marked for prompt caching.
 */
export function createApiKeyProvider(apiKey: string, model: string): AgentProvider {
  const client = new Anthropic({ apiKey });

  return {
    id: 'anthropic-api',
    async streamTurn(input: AgentTurnInput): Promise<AgentTurnResult> {
      const messages: MessageParam[] = [{ role: 'user', content: input.prompt }];
      const system = [
        { type: 'text', text: input.system, cache_control: EPHEMERAL },
      ] as unknown as SystemParam;
      const tools = toolsForMode(input.host.mode).map((name) => ({
        name,
        description: TOOL_DESCRIPTIONS[name],
        input_schema: toolInputSchema(name),
      })) as unknown as ToolsParam;
      let text = '';
      let stopReason = 'end_turn';
      let usage = emptyUsage();

      for (let hop = 0; hop < MAX_HOPS; hop++) {
        const stream = client.messages.stream(
          {
            model,
            max_tokens: 8192,
            system,
            tools,
            messages: withCacheBreakpoint(messages),
          },
          { signal: input.signal },
        );

        let sawText = false;
        stream.on('text', (delta) => {
          sawText = true;
          text += delta;
          input.host.emit({ type: 'text', delta });
        });

        const message = await stream.finalMessage();
        usage = addUsage(usage, fromAnthropicUsage(message.usage));
        const toolUses = message.content.filter(
          (b): b is Extract<(typeof message.content)[number], { type: 'tool_use' }> =>
            b.type === 'tool_use',
        );
        if (toolUses.length === 0) {
          if (!sawText) {
            // Defensive: some SDK versions/transport combinations only expose the final block.
            const textBlock = message.content.find((b) => b.type === 'text');
            if (textBlock?.text) {
              text += textBlock.text;
              input.host.emit({ type: 'text', delta: textBlock.text });
            }
          }
          stopReason = message.stop_reason ?? 'end_turn';
          break;
        }

        messages.push({ role: 'assistant', content: message.content });
        const results: {
          type: 'tool_result';
          tool_use_id: string;
          content: string;
          is_error: boolean;
        }[] = [];
        for (const block of toolUses) {
          const result = await executeTool(input.host, block.name, block.input);
          results.push({
            type: 'tool_result',
            tool_use_id: block.id,
            content: result.text,
            is_error: result.isError,
          });
        }
        messages.push({ role: 'user', content: results } as MessageParam);
      }

      return { text, stopReason, usage };
    },
  };
}
