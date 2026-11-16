import type Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { modelDisplayName } from '../../src/services/aiModels';
import type { AiUsage } from '../../src/types';
import { AiError, type AiClient, type AiConverseRequest, type AiConverseResponse, type AiToolRequest } from './client';

/** Where OpenAI is, whatever the environment says. */
export const OPENAI_API_URL = 'https://api.openai.com/v1';
/**
 * Stated outright, after anything OPENAI_CUSTOM_HEADERS adds: this key, and no
 * organization or project the shell names (which could re-bill the calls).
 */
export const openAiHeaders = (apiKey: string) => ({ authorization: `Bearer ${apiKey}`, 'openai-organization': null, 'openai-project': null });

/**
 * OpenAI behind the same AiClient as Claude, so reports, categorizing,
 * receipts and the chat work unchanged on either. The rest of the app speaks
 * the Messages API's shapes (the chat stores its history that way); this
 * translates to Chat Completions and back:
 *
 *  - a JSON answer is one forced function call (OpenAI allows forcing it),
 *    validated with zod, with one corrective retry — as for Claude;
 *  - the chat's turns map tool_use ↔ tool_calls and tool_result ↔ a `tool`
 *    message; Claude's thinking blocks in an old history are left out;
 *  - `effort` becomes `reasoning_effort` on the models that reason (o-series,
 *    GPT-5), which also get room for that reasoning; others don't take it.
 *
 * The key, its header and the address are passed in outright, so nothing in
 * the server's environment (OPENAI_BASE_URL, OPENAI_CUSTOM_HEADERS, an
 * organization or project id) can redirect, re-key or re-bill the app's calls. The same data leaves as for Claude: the privacy
 * boundary is upstream of every client.
 */

export interface OpenAiConfig {
  apiKey: string;
  model: string;
}

type ChatApi = Pick<OpenAI, 'chat'>;

/** The models that reason (and take `reasoning_effort`) — not the chat-tuned GPT-5. */
const REASONS = /^(?:o\d|gpt-5)(?![\w.-]*chat)/;
/** What a reasoning model gets on top of the answer's own budget: its reasoning counts against the same limit. */
const REASONING_ROOM = 8_000;

function toAiError(error: unknown, model: string): AiError {
  if (error instanceof AiError) return error;
  // The technical reason goes to the log (diagnostics scrub it); people get words.
  if (error instanceof OpenAI.APIError) console.warn(`[ai] OpenAI refused: HTTP ${error.status ?? '?'} ${String(error.message).slice(0, 200)}`);
  // Most specific first; SDK messages are not echoed wholesale (they can embed request details).
  if (error instanceof OpenAI.AuthenticationError || error instanceof OpenAI.PermissionDeniedError) {
    return new AiError('auth', `OpenAI rejected the request. The API key is invalid, or this account has no access to ${modelDisplayName(model)} — check it in Settings › AI connection.`);
  }
  if (error instanceof OpenAI.NotFoundError) return new AiError('model', `OpenAI has no model "${model}" for this account. Pick another in Settings › AI model.`);
  if (error instanceof OpenAI.RateLimitError) return new AiError('rate-limit', 'OpenAI rate limit or quota reached — wait a minute, or check the account’s billing, and try again.');
  if (error instanceof OpenAI.BadRequestError) return new AiError('bad-request', 'OpenAI couldn’t take that request. Try again; if it keeps happening, pick another model in Settings › AI model.');
  if (error instanceof OpenAI.APIConnectionError) return new AiError('network', 'Could not reach OpenAI. Check the network connection.');
  if (error instanceof OpenAI.APIError) return new AiError('upstream', 'OpenAI had a problem answering just now. Try again in a moment.');
  return new AiError('unexpected', 'The analysis hit an unexpected error.');
}

const addUsage = (total: AiUsage, usage: OpenAI.CompletionUsage | undefined): void => {
  total.inputTokens += usage?.prompt_tokens ?? 0;
  total.outputTokens += usage?.completion_tokens ?? 0;
  total.requests += 1;
};

const asFunction = (tool: { name: string; description?: string; input_schema: unknown }): OpenAI.Chat.ChatCompletionFunctionTool => ({
  type: 'function',
  function: { name: tool.name, ...(tool.description && { description: tool.description }), parameters: tool.input_schema as Record<string, unknown> },
});

const functionCalls = (message: OpenAI.Chat.ChatCompletionMessage): OpenAI.Chat.ChatCompletionMessageFunctionToolCall[] =>
  (message.tool_calls ?? []).filter((call): call is OpenAI.Chat.ChatCompletionMessageFunctionToolCall => call.type === 'function');

const parseArguments = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const textOf = (content: string | Anthropic.ToolResultBlockParam['content'] | undefined): string =>
  typeof content === 'string' ? content : (content ?? []).map((block) => (block.type === 'text' ? block.text : '')).join('\n');

/** The chat's history (Messages-API turns) as Chat Completions messages. */
export function toChatMessages(system: string, messages: Anthropic.MessageParam[]): OpenAI.Chat.ChatCompletionMessageParam[] {
  const out: OpenAI.Chat.ChatCompletionMessageParam[] = [{ role: 'system', content: system }];
  for (const message of messages) {
    if (typeof message.content === 'string') {
      out.push({ role: message.role, content: message.content });
      continue;
    }
    if (message.role === 'user') {
      // Tool results answer the assistant's calls just before them; any text the person wrote follows.
      for (const block of message.content) {
        if (block.type === 'tool_result') out.push({ role: 'tool', tool_call_id: block.tool_use_id, content: textOf(block.content) || '(empty)' });
      }
      const text = message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
      if (text) out.push({ role: 'user', content: text });
      continue;
    }
    const text = message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
    const calls = message.content.flatMap((block): OpenAI.Chat.ChatCompletionMessageFunctionToolCall[] =>
      block.type === 'tool_use' ? [{ id: block.id, type: 'function', function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) } }] : [],
    );
    out.push({ role: 'assistant', content: text || null, ...(calls.length > 0 && { tool_calls: calls }) });
  }
  return out;
}

/** OpenAI's answer as the Messages-API content the chat stores. */
export function fromChatMessage(message: OpenAI.Chat.ChatCompletionMessage): Anthropic.ContentBlock[] {
  const blocks: Anthropic.ContentBlock[] = [];
  if (message.content) blocks.push({ type: 'text', text: message.content, citations: null } as Anthropic.TextBlock);
  for (const call of functionCalls(message)) {
    const input = parseArguments(call.function.arguments);
    blocks.push({ type: 'tool_use', id: call.id, name: call.function.name, input: input && typeof input === 'object' ? input : {} } as Anthropic.ToolUseBlock);
  }
  return blocks;
}

const STOP: Record<string, Anthropic.Message['stop_reason']> = { tool_calls: 'tool_use', length: 'max_tokens', content_filter: 'refusal', stop: 'end_turn' };

/** `sdk` is injectable so tests can script answers; production always uses the real OpenAI client. */
export function createOpenAiAi(
  config: OpenAiConfig,
  sdk: ChatApi = new OpenAI({ apiKey: config.apiKey, baseURL: OPENAI_API_URL, organization: null, project: null, defaultHeaders: openAiHeaders(config.apiKey) }),
): AiClient {
  const reasons = REASONS.test(config.model);
  const limits = (maxTokens: number, effort: AiToolRequest<unknown>['effort']) =>
    reasons ? { max_completion_tokens: maxTokens + REASONING_ROOM, reasoning_effort: effort } : { max_completion_tokens: maxTokens };

  return {
    model: config.model,

    async callTool<T>(request: AiToolRequest<T>) {
      const usage: AiUsage = { inputTokens: 0, outputTokens: 0, requests: 0 };
      const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
        { role: 'system', content: request.system },
        {
          role: 'user',
          content: request.images?.length
            ? [
                ...request.images.map((image): OpenAI.Chat.ChatCompletionContentPartImage => ({ type: 'image_url', image_url: { url: `data:${image.mediaType};base64,${image.data}` } })),
                { type: 'text', text: request.user },
              ]
            : request.user,
        },
      ];

      for (let attempt = 0; attempt < 2; attempt += 1) {
        let response: OpenAI.Chat.ChatCompletion;
        try {
          response = await sdk.chat.completions.create({
            model: config.model,
            messages,
            tools: [asFunction(request.tool)],
            tool_choice: { type: 'function', function: { name: request.tool.name } },
            ...limits(request.maxTokens, request.effort),
          });
        } catch (error) {
          throw toAiError(error, config.model);
        }
        addUsage(usage, response.usage);
        const choice = response.choices[0];
        if (!choice) throw new AiError('invalid-output', 'OpenAI returned no answer.');
        if (choice.finish_reason === 'content_filter' || choice.message.refusal) throw new AiError('refusal', 'The model declined to analyze this data.');
        if (choice.finish_reason === 'length') throw new AiError('too-long', 'The model ran out of room before finishing. Try a shorter period.');

        // The model may call more than once: any valid call is the answer.
        const calls = functionCalls(choice.message);
        const attempts = calls
          .filter((candidate) => candidate.function.name === request.tool.name)
          .map((candidate) => {
            const input = parseArguments(candidate.function.arguments);
            return { call: candidate, input, parsed: request.schema.safeParse(input) };
          });
        const valid = attempts.find((attempt) => attempt.parsed.success);
        if (valid?.parsed.success) return { data: valid.parsed.data, usage };

        // One corrective turn: tell the model exactly what was wrong — answering
        // EVERY call it made, since OpenAI refuses a turn that leaves one unanswered.
        const first = attempts[0];
        const problem = !first
          ? `You did not call the ${request.tool.name} function.`
          : first.input === undefined
            ? 'The arguments were not valid JSON.'
            : first.parsed.error!.issues.slice(0, 5).map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
        messages.push(choice.message);
        if (calls.length === 0) messages.push({ role: 'user', content: `${problem} Call it now with your complete answer.` });
        for (const answered of calls) {
          messages.push({ role: 'tool', tool_call_id: answered.id, content: `Invalid input — ${problem}. Call ${request.tool.name} again, once, with corrected input.` });
        }
      }
      throw new AiError('invalid-output', 'The model did not return a usable answer after a retry.');
    },

    async converse(request: AiConverseRequest): Promise<AiConverseResponse> {
      let response: OpenAI.Chat.ChatCompletion;
      try {
        response = await sdk.chat.completions.create({
          model: config.model,
          messages: toChatMessages(request.system, request.messages),
          tools: request.tools.map(asFunction),
          tool_choice: request.toolChoice,
          ...limits(request.maxTokens, request.effort),
        });
      } catch (error) {
        throw toAiError(error, config.model);
      }
      const usage: AiUsage = { inputTokens: 0, outputTokens: 0, requests: 0 };
      addUsage(usage, response.usage);
      const choice = response.choices[0];
      if (!choice) throw new AiError('invalid-output', 'OpenAI returned no answer.');
      return { content: fromChatMessage(choice.message), stopReason: STOP[choice.finish_reason] ?? 'end_turn', usage };
    },
  };
}
