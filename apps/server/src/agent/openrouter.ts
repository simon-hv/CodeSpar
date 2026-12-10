import { chatCompletion, type ChatMessage, type OpenRouterOptions } from '../llm/openrouter.js';
import { TOOL_DESCRIPTIONS, executeTool, toolInputSchema, toolsForMode } from './tools.js';
import type { AgentProvider, AgentTurnInput, AgentTurnResult } from './provider.js';
import { addUsage, emptyUsage } from '../llm/usage.js';

const MAX_HOPS = 24;

/**
 * OpenRouter agent provider (SPEC §6): the same five tools and server-side tool loop as the
 * Anthropic API provider, over OpenAI-compatible function calling. Text deltas stream to the
 * client; each tool call runs through `executeTool` (approvals, sealing, event log) and its
 * result goes back as a `tool` message.
 */
export function createOpenRouterAgentProvider(opts: OpenRouterOptions): AgentProvider {
  return {
    id: 'openrouter',
    async streamTurn(input: AgentTurnInput): Promise<AgentTurnResult> {
      const tools = toolsForMode(input.host.mode).map((name) => ({
        name,
        description: TOOL_DESCRIPTIONS[name],
        parameters: toolInputSchema(name),
      }));
      const messages: ChatMessage[] = [{ role: 'user', content: input.prompt }];
      let text = '';
      let usage = emptyUsage();

      for (let hop = 0; hop < MAX_HOPS; hop++) {
        const res = await chatCompletion(opts, {
          system: input.system,
          messages,
          tools,
          maxTokens: 8192,
          signal: input.signal,
          onText: (delta) => {
            text += delta;
            input.host.emit({ type: 'text', delta });
          },
        });
        usage = addUsage(usage, res.usage ?? { ...emptyUsage(), calls: 1 });
        if (res.toolCalls.length === 0) {
          return {
            text,
            stopReason: res.finishReason === 'length' ? 'max_tokens' : 'end_turn',
            usage,
          };
        }
        messages.push({ role: 'assistant', content: res.text, toolCalls: res.toolCalls });
        for (const call of res.toolCalls) {
          const result = await executeTool(input.host, call.name, call.input);
          messages.push({
            role: 'tool',
            toolCallId: call.id,
            content: result.isError ? `ERROR: ${result.text}` : result.text,
          });
        }
      }
      return { text, stopReason: 'max_hops', usage };
    },
  };
}
