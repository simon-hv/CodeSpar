import { chatCompletion, type OpenRouterOptions } from '../llm/openrouter.js';
import type { CoachProvider, CoachTurnInput } from './provider.js';
import { emptyUsage } from '../llm/usage.js';

/**
 * Coach provider for OpenRouter (SPEC §7). One chat completion with NO tools: the coach cannot
 * read the workspace or run anything. The anti-spoiler guard (coach/guard.ts) checks the reply
 * exactly as for the other providers.
 */
export function createCoachOpenRouterProvider(
  opts: OpenRouterOptions,
  // Generous: reasoning models count their thinking in max_tokens, and the debrief is JSON.
  maxTokens = 8192,
): CoachProvider {
  return {
    id: 'openrouter',
    async stream(input: CoachTurnInput): Promise<string> {
      const res = await chatCompletion(opts, {
        system: input.system,
        messages: [{ role: 'user', content: input.prompt }],
        maxTokens,
        signal: input.signal,
      });
      input.onUsage?.(res.usage ?? { ...emptyUsage(), calls: 1 });
      if (!res.text.trim()) throw new Error('Coach model returned an empty reply');
      return res.text;
    },
  };
}
