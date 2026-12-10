import Anthropic from '@anthropic-ai/sdk';
import { DEFAULT_ANTHROPIC_MODEL } from '../settings.js';
import type { CompletionRequest, LlmProvider } from './provider.js';

const DEFAULT_MODEL = DEFAULT_ANTHROPIC_MODEL;

/** Anthropic Messages API with an API key (streamed, so long generations don't time out). */
export class AnthropicApiProvider implements LlmProvider {
  readonly name = 'anthropic-api';
  private readonly client: Anthropic;

  constructor(
    apiKey: string,
    private readonly model = DEFAULT_MODEL,
  ) {
    this.client = new Anthropic({ apiKey });
  }

  async complete(req: CompletionRequest): Promise<string> {
    const stream = this.client.messages.stream(
      {
        model: this.model,
        max_tokens: req.maxTokens ?? 32_000,
        system: req.system,
        messages: [{ role: 'user', content: req.prompt }],
      },
      { signal: req.signal },
    );
    const message = await stream.finalMessage();
    if (message.stop_reason === 'max_tokens') {
      throw new Error('model reply truncated (max_tokens reached)');
    }
    return message.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  }
}
