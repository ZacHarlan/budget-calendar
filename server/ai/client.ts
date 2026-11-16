import Anthropic from '@anthropic-ai/sdk';
import { AnthropicBedrockMantle } from '@anthropic-ai/bedrock-sdk';
import type { z } from 'zod';
import { modelDisplayName } from '../../src/services/aiModels';
import type { AiUsage } from '../../src/types';

/**
 * Claude, reached two ways with the same Messages API: on Amazon Bedrock with
 * a Bedrock API key (the official SDK's Mantle client, bedrock-mantle.{region}
 * .api.aws), or straight from the Anthropic API with an API key. (OpenAI is
 * server/ai/openaiClient.ts, behind the same AiClient interface.)
 *
 * JSON comes back as the input of a single tool call, validated with zod here
 * — Bedrock's endpoint has no structured outputs, and current models refuse a
 * forced tool choice, so the tool is offered with `auto` and the prompt asks
 * for it; an invalid or missing call gets one corrective retry.
 */

export interface AiToolRequest<T> {
  system: string;
  user: string;
  /** Pictures the model looks at before the text (a receipt), base64. */
  images?: { mediaType: 'image/jpeg' | 'image/png'; data: string }[];
  tool: { name: string; description: string; input_schema: Anthropic.Tool.InputSchema };
  schema: z.ZodType<T>;
  maxTokens: number;
  /** Classification does well at low/medium; interpretation earns `high`. */
  effort: 'low' | 'medium' | 'high';
}

/** One step of a conversation with tools the model may call (the chat). */
export interface AiConverseRequest {
  system: string;
  messages: Anthropic.MessageParam[];
  tools: Anthropic.Tool[];
  /** 'none' makes the model answer with what it already has (the lookup cap). */
  toolChoice: 'auto' | 'none';
  maxTokens: number;
  effort: 'low' | 'medium' | 'high';
}

export interface AiConverseResponse {
  content: Anthropic.ContentBlock[];
  stopReason: Anthropic.Message['stop_reason'];
  usage: AiUsage;
}

export interface AiClient {
  readonly model: string;
  callTool<T>(request: AiToolRequest<T>): Promise<{ data: T; usage: AiUsage }>;
  /** The chat's model step. Bedrock's client always has it; test fakes add it when a test chats. */
  converse?(request: AiConverseRequest): Promise<AiConverseResponse>;
}

/** Why an AI feature can't run yet, and where to fix it. */
export const NOT_CONNECTED = 'No AI service is connected yet: add a key in Settings › AI (Anthropic, OpenAI or Amazon Bedrock), then try again.';
/** The same in the demo, which uses the service connected for the real data and can't change it. */
export const NOT_CONNECTED_IN_DEMO = 'No AI service is connected yet. The demo uses the one connected for your own data: go Back to my data, add a key in Settings › AI, then come back.';

/** Where the Anthropic API is, whatever the environment says. */
export const ANTHROPIC_API_URL = 'https://api.anthropic.com';
/** Bedrock's Anthropic endpoint in a region (validated by loadAiConfig and the API). */
export const bedrockMantleUrl = (region: string) => `https://bedrock-mantle.${region}.api.aws/anthropic`;

/**
 * The SDKs add headers from ANTHROPIC_CUSTOM_HEADERS / OPENAI_CUSTOM_HEADERS
 * AFTER their own, so a shell variable could swap the key. Headers given here
 * come last of all: each client states its own auth outright and clears the
 * other kind.
 */
export const anthropicKeyHeaders = (apiKey: string) => ({ 'x-api-key': apiKey, authorization: null });
export const bearerHeaders = (token: string) => ({ authorization: `Bearer ${token}`, 'x-api-key': null });

/** A failure with a message that is safe and useful to show the user. */
export class AiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface BedrockConfig {
  bearerToken: string;
  region: string;
  model: string;
}

export interface AnthropicConfig {
  apiKey: string;
  model: string;
}

/** Who the errors are about, and what fixes them. */
interface Service {
  name: string;
  /** Where the credential lives, for "check …". */
  credential: string;
  notFound: (model: string) => string;
  network: string;
}

const addUsage = (total: AiUsage, usage: Anthropic.Usage): void => {
  total.inputTokens += usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
  total.outputTokens += usage.output_tokens;
  total.requests += 1;
};

function toAiError(error: unknown, model: string, service: Service): AiError {
  if (error instanceof AiError) return error;
  const { name } = service;
  // The technical reason goes to the log (diagnostics scrub it); people get words.
  if (error instanceof Anthropic.APIError) console.warn(`[ai] ${name} refused: HTTP ${error.status ?? '?'} ${String(error.message).slice(0, 200)}`);
  // Most specific first; SDK messages are not echoed wholesale (they can embed request details).
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return new AiError(
      'auth',
      `${name} rejected the request. The ${service.credential} is invalid or expired, or this account has no access to ${modelDisplayName(model)} — check it in Settings › AI connection.`,
    );
  }
  if (error instanceof Anthropic.NotFoundError) return new AiError('model', service.notFound(model));
  if (error instanceof Anthropic.RateLimitError) return new AiError('rate-limit', `${name} rate limit reached — wait a minute and try again.`);
  if (error instanceof Anthropic.BadRequestError && /credit balance/i.test(String(error.message))) {
    // Seen live: an Anthropic API account with no prepaid credit left answers every request this way.
    return new AiError('billing', `${name} says the account has no credit left. Add credits in its billing settings (for the Anthropic API: console.anthropic.com › Plans & Billing), then try again.`);
  }
  if (error instanceof Anthropic.BadRequestError && /data retention/i.test(String(error.message))) {
    // Seen live: some models need a data-retention arrangement the account doesn't have.
    return new AiError(
      'model',
      `${name} won't run ${modelDisplayName(model)} for this account (its data-retention setting doesn't allow that model). Pick another model in Settings › AI model — Default, or Claude Opus 5.5.`,
    );
  }
  if (error instanceof Anthropic.BadRequestError) {
    return new AiError('bad-request', `${name} couldn’t take that request. Try again; if it keeps happening, pick another model in Settings › AI model.`);
  }
  if (error instanceof Anthropic.APIConnectionError) return new AiError('network', service.network);
  if (error instanceof Anthropic.APIError) return new AiError('upstream', `${name} had a problem answering just now. Try again in a moment.`);
  return new AiError('unexpected', 'The analysis hit an unexpected error.');
}

/**
 * `sdk` is injectable so tests can script model responses; production always
 * uses the real Bedrock client — at the region's own address (never
 * ANTHROPIC_BEDROCK_MANTLE_BASE_URL), with the saved key.
 */
export function createBedrockAi(
  config: BedrockConfig,
  sdk: Pick<AnthropicBedrockMantle, 'messages'> = new AnthropicBedrockMantle({
    apiKey: config.bearerToken,
    awsRegion: config.region,
    baseURL: bedrockMantleUrl(config.region),
    defaultHeaders: bearerHeaders(config.bearerToken),
  }),
): AiClient {
  return messagesClient(config.model, sdk, {
    name: 'Amazon Bedrock',
    credential: 'Bedrock API key',
    // Seen live: newer models exist in some regions only (us-east-2 served just Haiku 4.5; us-east-1 served all).
    notFound: (model) =>
      `Bedrock has no model "${model}" in ${config.region}. Newer models are not offered in every region — try the us-east-1 region in Settings › AI connection, or pick another model.`,
    network: 'Could not reach Amazon Bedrock. Check the network connection and the region.',
  });
}

/**
 * The Anthropic API with an API key. The key, its header and the address are
 * passed in outright, so nothing in the server's environment
 * (ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN, ANTHROPIC_CUSTOM_HEADERS, a CLI
 * login) can redirect or re-key the app's calls.
 */
export function createAnthropicAi(
  config: AnthropicConfig,
  sdk: Pick<Anthropic, 'messages'> = new Anthropic({
    apiKey: config.apiKey,
    authToken: null,
    baseURL: ANTHROPIC_API_URL,
    defaultHeaders: anthropicKeyHeaders(config.apiKey),
  }),
): AiClient {
  return messagesClient(config.model, sdk, {
    name: 'The Anthropic API',
    credential: 'Anthropic API key',
    notFound: (model) => `The Anthropic API has no model "${model}". Pick another in Settings › AI model.`,
    network: 'Could not reach the Anthropic API. Check the network connection.',
  });
}

function messagesClient(model: string, client: Pick<Anthropic, 'messages'> | Pick<AnthropicBedrockMantle, 'messages'>, service: Service): AiClient {
  const config = { model };

  return {
    model: config.model,
    async callTool<T>(request: AiToolRequest<T>) {
      const usage: AiUsage = { inputTokens: 0, outputTokens: 0, requests: 0 };
      const messages: Anthropic.MessageParam[] = [
        {
          role: 'user',
          content: request.images?.length
            ? [
                ...request.images.map((image): Anthropic.ImageBlockParam => ({ type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } })),
                { type: 'text', text: request.user },
              ]
            : request.user,
        },
      ];

      for (let attempt = 0; attempt < 2; attempt += 1) {
        let response: Anthropic.Message;
        try {
          // Streamed so long outputs cannot hit HTTP timeouts. Thinking is left at the
          // model default (adaptive); `effort` sets how much of it the task deserves.
          response = await client.messages
            .stream({
              model: config.model,
              max_tokens: request.maxTokens,
              system: request.system,
              output_config: { effort: request.effort },
              tools: [request.tool],
              tool_choice: { type: 'auto' },
              messages,
            })
            .finalMessage();
        } catch (error) {
          throw toAiError(error, config.model, service);
        }
        addUsage(usage, response.usage);

        if (response.stop_reason === 'refusal') throw new AiError('refusal', 'The model declined to analyze this data.');
        if (response.stop_reason === 'max_tokens') {
          throw new AiError('too-long', 'The model ran out of room before finishing. Try a shorter period.');
        }

        const call = response.content.find(
          (block): block is Anthropic.ToolUseBlock => block.type === 'tool_use' && block.name === request.tool.name,
        );
        const parsed = call ? request.schema.safeParse(call.input) : null;
        if (parsed?.success) return { data: parsed.data, usage };

        // One corrective turn: tell the model exactly what was wrong.
        const problem = parsed
          ? parsed.error.issues.slice(0, 5).map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')
          : `You did not call the ${request.tool.name} tool.`;
        messages.push({ role: 'assistant', content: response.content });
        messages.push({
          role: 'user',
          content: call
            ? [{ type: 'tool_result', tool_use_id: call.id, is_error: true, content: `Invalid input — ${problem}. Call ${request.tool.name} again with corrected input.` }]
            : `${problem} Call it now with your complete answer.`,
        });
      }
      throw new AiError('invalid-output', 'The model did not return a usable answer after a retry.');
    },

    async converse(request: AiConverseRequest): Promise<AiConverseResponse> {
      let response: Anthropic.Message;
      try {
        response = await client.messages
          .stream({
            model: config.model,
            max_tokens: request.maxTokens,
            system: request.system,
            output_config: { effort: request.effort },
            tools: request.tools,
            tool_choice: { type: request.toolChoice },
            messages: request.messages,
          })
          .finalMessage();
      } catch (error) {
        throw toAiError(error, config.model, service);
      }
      const usage: AiUsage = { inputTokens: 0, outputTokens: 0, requests: 0 };
      addUsage(usage, response.usage);
      return { content: response.content, stopReason: response.stop_reason, usage };
    },
  };
}
