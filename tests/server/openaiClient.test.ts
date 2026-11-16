import type Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { AiError, type AiToolRequest } from '../../server/ai/client';
import { createOpenAiAi } from '../../server/ai/openaiClient';
import { isOpenAiChatModelId } from '../../src/services/aiModels';

const request: AiToolRequest<{ answer: number }> = {
  system: 'sys',
  user: 'question',
  tool: { name: 'record', description: 'd', input_schema: { type: 'object', properties: { answer: { type: 'number' } }, required: ['answer'] } },
  schema: z.object({ answer: z.number() }),
  maxTokens: 1_000,
  effort: 'low',
};

const completion = (message: Partial<OpenAI.Chat.ChatCompletionMessage>, finish_reason = 'tool_calls') =>
  ({
    id: 'c1',
    object: 'chat.completion',
    created: 0,
    model: 'gpt-5',
    choices: [{ index: 0, finish_reason, logprobs: null, message: { role: 'assistant', content: null, refusal: null, ...message } }],
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
  }) as OpenAI.Chat.ChatCompletion;
const call = (args: string, id = 'call_1', name = 'record') => ({ tool_calls: [{ id, type: 'function' as const, function: { name, arguments: args } }] });

/** A scripted stand-in for the SDK: each request returns (or throws) the next scripted item. */
function scripted(...script: (OpenAI.Chat.ChatCompletion | Error)[]) {
  const create = vi.fn(async (_params: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming) => {
    const next = script.shift();
    if (!next) throw new Error('script exhausted');
    if (next instanceof Error) throw next;
    return next;
  });
  return { sdk: { chat: { completions: { create } } } as never, create };
}

describe('OpenAI client wrapper — a JSON answer', () => {
  test('one forced function call, validated; reasoning models get the effort and room to reason', async () => {
    const { sdk, create } = scripted(completion(call('{"answer":42}')));
    expect(await createOpenAiAi({ apiKey: 'k', model: 'gpt-5' }, sdk).callTool(request)).toEqual({ data: { answer: 42 }, usage: { inputTokens: 100, outputTokens: 20, requests: 1 } });
    expect(create.mock.calls[0]![0]).toMatchObject({
      model: 'gpt-5',
      tool_choice: { type: 'function', function: { name: 'record' } },
      tools: [{ type: 'function', function: { name: 'record', parameters: request.tool.input_schema } }],
      reasoning_effort: 'low',
      max_completion_tokens: 9_000,
      messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'question' }],
    });

    const older = scripted(completion(call('{"answer":1}')));
    await createOpenAiAi({ apiKey: 'k', model: 'gpt-4.1' }, older.sdk).callTool(request);
    expect(older.create.mock.calls[0]![0]).not.toHaveProperty('reasoning_effort');
    expect(older.create.mock.calls[0]![0]).toMatchObject({ max_completion_tokens: 1_000 });
  });

  test('wrong or unreadable arguments get one corrective turn answering that call', async () => {
    const { sdk, create } = scripted(completion(call('{"answer":"forty-two"}')), completion(call('{"answer":42}', 'call_2')));
    expect((await createOpenAiAi({ apiKey: 'k', model: 'gpt-5' }, sdk).callTool(request)).data).toEqual({ answer: 42 });
    const retry = create.mock.calls[1]![0].messages;
    expect(retry).toHaveLength(4);
    expect(retry[3]).toMatchObject({ role: 'tool', tool_call_id: 'call_1', content: expect.stringContaining('answer') });

    const garbled = scripted(completion(call('{answer: 4')), completion(call('{nope')));
    await expect(createOpenAiAi({ apiKey: 'k', model: 'gpt-5' }, garbled.sdk).callTool(request)).rejects.toMatchObject({ code: 'invalid-output' });
    expect(garbled.create.mock.calls[1]![0].messages[3]).toMatchObject({ content: expect.stringContaining('not valid JSON') });
  });

  test('REGRESSION: when the model made several calls, a valid one is used — or the corrective turn answers every call', async () => {
    const several = (first: string, second: string) => ({
      tool_calls: [
        { id: 'call_a', type: 'function' as const, function: { name: 'record', arguments: first } },
        { id: 'call_b', type: 'function' as const, function: { name: 'record', arguments: second } },
      ],
    });
    const valid = scripted(completion(several('{"answer":"x"}', '{"answer":7}')));
    expect((await createOpenAiAi({ apiKey: 'k', model: 'gpt-5' }, valid.sdk).callTool(request)).data).toEqual({ answer: 7 });
    expect(valid.create).toHaveBeenCalledTimes(1);

    const { sdk, create } = scripted(completion(several('{"answer":"x"}', '{"answer":"y"}')), completion(call('{"answer":5}', 'call_c')));
    expect((await createOpenAiAi({ apiKey: 'k', model: 'gpt-5' }, sdk).callTool(request)).data).toEqual({ answer: 5 });
    // OpenAI refuses a turn that leaves any of the assistant's calls unanswered.
    expect(create.mock.calls[1]![0].messages.slice(3).map((message) => ('tool_call_id' in message ? message.tool_call_id : message.role))).toEqual(['call_a', 'call_b']);
  });

  test('REGRESSION: only chat models this app can call are offered; a chat-tuned GPT-5 gets no reasoning setting', async () => {
    for (const id of ['gpt-5', 'gpt-5-mini', 'gpt-4.1-mini', 'o3', 'o4-mini']) expect(isOpenAiChatModelId(id), id).toBe(true);
    for (const id of ['gpt-3.5-turbo-instruct', 'o3-pro', 'gpt-5-pro', 'gpt-5-pro-2025-10-06', 'gpt-5-chat-latest', 'o1-mini', 'o1-preview', 'o3-deep-research']) {
      expect(isOpenAiChatModelId(id), id).toBe(false);
    }
    const { sdk, create } = scripted(completion(call('{"answer":1}')));
    await createOpenAiAi({ apiKey: 'k', model: 'gpt-5-chat-latest' }, sdk).callTool(request);
    expect(create.mock.calls[0]![0]).not.toHaveProperty('reasoning_effort');
  });

  test('a receipt picture goes first, as a data address', async () => {
    const { sdk, create } = scripted(completion(call('{"answer":3}')));
    await createOpenAiAi({ apiKey: 'k', model: 'gpt-5' }, sdk).callTool({ ...request, images: [{ mediaType: 'image/jpeg', data: 'QUJD' }] });
    expect(create.mock.calls[0]![0].messages[1]).toEqual({
      role: 'user',
      content: [{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } }, { type: 'text', text: 'question' }],
    });
  });

  test.each([
    [completion(call('{"answer":1}'), 'content_filter'), 'refusal'],
    [completion({ refusal: 'I can’t help with that.' }, 'stop'), 'refusal'],
    [completion(call('{"answer":1}'), 'length'), 'too-long'],
  ])('a refusal or a cut-off answer is reported, never parsed (%#)', async (response, code) => {
    await expect(createOpenAiAi({ apiKey: 'k', model: 'gpt-5' }, scripted(response).sdk).callTool(request)).rejects.toMatchObject({ code });
  });

  test.each([
    [new OpenAI.AuthenticationError(401, undefined, 'Incorrect API key provided: sk-test-key', new Headers()), 'auth'],
    [new OpenAI.NotFoundError(404, undefined, 'no model', new Headers()), 'model'],
    [new OpenAI.RateLimitError(429, undefined, 'quota', new Headers()), 'rate-limit'],
    [new OpenAI.APIConnectionError({ message: 'ECONNRESET' }), 'network'],
    [new Error('something with sk-test-key inside'), 'unexpected'],
  ])('SDK errors become safe, actionable messages: %s', async (error, code) => {
    const failure = await createOpenAiAi({ apiKey: 'sk-test-key', model: 'gpt-5' }, scripted(error).sdk).callTool(request).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(AiError);
    expect(failure).toMatchObject({ code });
    expect((failure as Error).message).not.toContain('sk-test-key');
  });
});

describe('OpenAI client wrapper — the chat', () => {
  const history: Anthropic.MessageParam[] = [
    { role: 'user', content: 'What did I spend on groceries?' },
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'Claude’s own reasoning', signature: 's' },
        { type: 'text', text: 'Let me look.' },
        { type: 'tool_use', id: 'tu_1', name: 'spending', input: { category: 'Groceries' } },
      ],
    },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: [{ type: 'text', text: '{"total":"$412.00"}' }] }] },
    { role: 'assistant', content: [{ type: 'text', text: '$412.00.' }] },
    { role: 'user', content: [{ type: 'text', text: 'And dining?' }] },
  ];
  const tools: Anthropic.Tool[] = [{ name: 'spending', description: 'Totals', input_schema: { type: 'object', properties: { category: { type: 'string' } } } }];

  test('the stored history is translated turn for turn; Claude’s thinking is left out', async () => {
    const { sdk, create } = scripted(completion({ content: 'Dining was $96.50.' }, 'stop'));
    const reply = await createOpenAiAi({ apiKey: 'k', model: 'gpt-5' }, sdk).converse!({ system: 'be exact', messages: history, tools, toolChoice: 'none', maxTokens: 2_000, effort: 'medium' });
    expect(create.mock.calls[0]![0]).toMatchObject({ tool_choice: 'none', reasoning_effort: 'medium', tools: [{ type: 'function', function: { name: 'spending' } }] });
    expect(create.mock.calls[0]![0].messages).toEqual([
      { role: 'system', content: 'be exact' },
      { role: 'user', content: 'What did I spend on groceries?' },
      { role: 'assistant', content: 'Let me look.', tool_calls: [{ id: 'tu_1', type: 'function', function: { name: 'spending', arguments: '{"category":"Groceries"}' } }] },
      { role: 'tool', tool_call_id: 'tu_1', content: '{"total":"$412.00"}' },
      { role: 'assistant', content: '$412.00.' },
      { role: 'user', content: 'And dining?' },
    ]);
    expect(reply).toMatchObject({ content: [{ type: 'text', text: 'Dining was $96.50.' }], stopReason: 'end_turn', usage: { requests: 1 } });
  });

  test('a lookup the model asks for comes back as the tool_use the chat runs', async () => {
    const { sdk } = scripted(completion({ content: 'Checking.', ...call('{"category":"Dining"}', 'call_9', 'spending') }));
    const reply = await createOpenAiAi({ apiKey: 'k', model: 'gpt-5' }, sdk).converse!({ system: 's', messages: history, tools, toolChoice: 'auto', maxTokens: 2_000, effort: 'medium' });
    expect(reply.stopReason).toBe('tool_use');
    expect(reply.content).toMatchObject([
      { type: 'text', text: 'Checking.' },
      { type: 'tool_use', id: 'call_9', name: 'spending', input: { category: 'Dining' } },
    ]);
  });
});
