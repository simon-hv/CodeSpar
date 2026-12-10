import Anthropic from '@anthropic-ai/sdk';
import type { CoachProvider, CoachTurnInput } from './provider.js';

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
          system: input.system,
          messages: [{ role: 'user', content: input.prompt }],
        },
        { signal: input.signal },
      );
      let text = '';
      for (const block of message.content) {
        if (block.type === 'text') text += block.text;
      }
      if (!text.trim()) throw new Error('Coach model returned an empty reply');
      return text;
    },
  };
}
