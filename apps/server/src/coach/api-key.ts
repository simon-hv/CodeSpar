import Anthropic from '@anthropic-ai/sdk';
import type { CoachProvider, CoachTurnInput } from './provider.js';
import { fromAnthropicUsage } from '../llm/usage.js';

const EPHEMERAL = { type: 'ephemeral' } as const;

/**
 * The user message: a plain string, or — when the caller marked a stable prefix (coach hints:
 * brief + interviewer notes) — two text blocks with a prompt-cache breakpoint after the
 * prefix, so later hints and guard regenerations of the session read it from the cache.
 * Exported for tests.
 */
export function coachUserContent(
  input: Pick<CoachTurnInput, 'prompt' | 'cachePrefixChars'>,
): string | { type: 'text'; text: string; cache_control?: typeof EPHEMERAL }[] {
  const cut = input.cachePrefixChars ?? 0;
  if (cut <= 0 || cut >= input.prompt.length) return input.prompt;
  return [
    { type: 'text', text: input.prompt.slice(0, cut), cache_control: EPHEMERAL },
    { type: 'text', text: input.prompt.slice(cut) },
  ];
}

/**
 * Coach provider for the Anthropic API key (SPEC §7). Same provider settings as the agent, but
 * a single messages.create with NO tools: the coach cannot propose edits or run commands.
 */
export function createCoachApiKeyProvider(apiKey: string, model: string): CoachProvider {
  const client = new Anthropic({ apiKey });

  return {
    id: 'anthropic-api',
    async stream(input: CoachTurnInput): Promise<string> {
      const message = await client.messages.create(
        {
          model,
          max_tokens: 1024,
          system: [{ type: 'text', text: input.system, cache_control: EPHEMERAL }],
          messages: [{ role: 'user', content: coachUserContent(input) }],
        },
        { signal: input.signal },
      );
      input.onUsage?.(fromAnthropicUsage(message.usage));
      let text = '';
      for (const block of message.content) {
        if (block.type === 'text') text += block.text;
      }
      if (!text.trim()) throw new Error('Coach model returned an empty reply');
      return text;
    },
  };
}
