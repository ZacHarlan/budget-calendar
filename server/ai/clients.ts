import { createAnthropicAi, createBedrockAi, type AiClient } from './client';
import type { AiClientConfig } from './models';
import { createOpenAiAi } from './openaiClient';

/** The real client for the service in use (tests fake the model instead). */
export function createAiClient(config: AiClientConfig): AiClient {
  switch (config.provider) {
    case 'anthropic':
      return createAnthropicAi({ apiKey: config.apiKey ?? '', model: config.model });
    case 'openai':
      return createOpenAiAi({ apiKey: config.apiKey ?? '', model: config.model });
    default:
      return createBedrockAi({ bearerToken: config.bearerToken ?? '', region: config.region, model: config.model });
  }
}
