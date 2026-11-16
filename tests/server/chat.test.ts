import type Anthropic from '@anthropic-ai/sdk';
import type OpenAI from 'openai';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { MAX_LOOKUP_ROUNDS } from '../../server/ai/chat/chatService';
import { BUILT_IN_PROMPT } from '../../server/ai/chat/prompt';
import { AiError, type AiClient, type AiConverseRequest, type AiConverseResponse } from '../../server/ai/client';
import { descriptionKey } from '../../server/ai/descriptionKey';
import { createOpenAiAi } from '../../server/ai/openaiClient';
import { addDaysISO, todayISO } from '../../src/services/dateUtils';
import { formatCents } from '../../src/services/money';
import type { ChatConfig, ChatConversation } from '../../src/types';
import { fakeAi, getTestBackend, resetTestBackend, type TestBackend } from '../support/backend';

const usage = { inputTokens: 100, outputTokens: 20, requests: 1 };
const say = (text: string): AiConverseResponse => ({ content: [{ type: 'text', text, citations: null }] as Anthropic.ContentBlock[], stopReason: 'end_turn', usage });
const lookUp = (name: string, input: object, id = `call-${name}`): AiConverseResponse => ({
  content: [{ type: 'tool_use', id, name, input }] as Anthropic.ContentBlock[],
  stopReason: 'tool_use',
  usage,
});

/** A model that answers from a script, and remembers everything it was sent. */
function scriptedModel(steps: ((request: AiConverseRequest) => AiConverseResponse | Promise<AiConverseResponse>)[]) {
  const requests: AiConverseRequest[] = [];
  const client: AiClient = {
    model: 'anthropic.claude-opus-5-5',
    callTool: async () => {
      throw new Error('not used by the chat');
    },
    converse: async (request) => {
      requests.push(JSON.parse(JSON.stringify(request)) as AiConverseRequest);
      const step = steps.shift();
      if (!step) throw new Error('the script ran out');
      return step(request);
    },
  };
  fakeAi.client = client;
  return requests;
}

const toolResults = (request: AiConverseRequest) =>
  request.messages.flatMap((message) =>
    typeof message.content === 'string' ? [] : message.content.flatMap((block) => (block.type === 'tool_result' ? [JSON.parse(String(block.content))] : [])),
  );

let backend: TestBackend;
const today = todayISO();
let checking: number;
let card: number;

const call = (path: string, init?: RequestInit) => backend.app.fetch(new Request(`http://localhost${path}`, init));
const post = (path: string, body?: unknown) =>
  call(path, { method: 'POST', ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
const newChat = async () => ((await (await post('/api/ai/chat')).json()) as ChatConversation).id;
const ask = async (id: number, text: string) => {
  const response = await post(`/api/ai/chat/${id}/messages`, { text });
  await backend.chat.whenIdle();
  return response;
};
const conversation = async (id: number) => (await (await call(`/api/ai/chat/${id}`)).json()) as ChatConversation;

beforeEach(async () => {
  await resetTestBackend();
  backend = await getTestBackend();
  checking = await backend.repos.createAccount({ name: 'Northwind Bank – CHECKING (4821)', simplefinId: 'ACT-SECRET-1', startingBalanceCents: 300_000, startingBalanceDate: today, createdAt: '' });
  card = await backend.repos.createAccount({ name: 'Acme Card Mastercard®-7390 (7390)', simplefinId: 'ACT-SECRET-2', kind: 'debt', aprBps: 2499, startingBalanceCents: -80_000, startingBalanceDate: today, createdAt: '' });
  for (const back of [5, 35, 65]) {
    await backend.repos.createTransaction({ accountId: checking, date: addDaysISO(today, -back), description: 'COSTCO WHSE #5512 SPRINGFIELD', amountCents: -12_345, source: 'simplefin', createdAt: '' });
    await backend.repos.createTransaction({ accountId: checking, date: addDaysISO(today, -back - 2), description: 'ACH DEPOSIT ACME CORP PAYROLL NAME: JANE DOE', amountCents: 210_000, source: 'simplefin', createdAt: '' });
    await backend.repos.createTransaction({ accountId: card, date: addDaysISO(today, -back - 1), description: 'STREAMY.COM 866-555-0100', amountCents: -1_599, source: 'simplefin', createdAt: '' });
  }
  await backend.db.query(`INSERT INTO ai_description_categories (description_key, merchant, category, confidence, model) VALUES ($1, 'Costco', 'Groceries', 0.9, 'm')`, [
    descriptionKey('COSTCO WHSE #5512 SPRINGFIELD'),
  ]);
});

describe('a question and its answer', () => {
  test('the model looks it up, the app does the math, and the answer is kept with what was looked up', async () => {
    const requests = scriptedModel([
      () => lookUp('find_transactions', { text: 'costco' }),
      (request) => {
        const [found] = toolResults(request);
        return say(`You spent ${found.money_out} at Costco, over ${found.matched} trips.`);
      },
    ]);
    const id = await newChat();
    const started = await post(`/api/ai/chat/${id}/messages`, { text: 'How much have I spent at Costco?' });
    expect(started.status).toBe(202);
    expect(await started.json()).toMatchObject({ status: 'running', progress: 'Thinking…' });
    await backend.chat.whenIdle();

    const chat = await conversation(id);
    expect(chat).toMatchObject({ status: 'idle', title: 'How much have I spent at Costco?' });
    expect(chat.messages).toEqual([
      expect.objectContaining({ role: 'user', text: 'How much have I spent at Costco?' }),
      expect.objectContaining({
        role: 'assistant',
        text: `You spent ${formatCents(3 * 12_345)} at Costco, over 3 trips.`,
        lookups: ['Searched transactions for “costco”'],
        modelName: 'Claude Opus 5.5',
      }),
    ]);
    expect(requests).toHaveLength(2);
    expect(requests[0]!.toolChoice).toBe('auto');
    expect(requests[0]!.system).toContain(BUILT_IN_PROMPT);
    expect(requests[0]!.system).toContain(`(${today})`);
  });

  test('a follow-up carries the conversation so far', async () => {
    const requests = scriptedModel([() => say('About $370.'), () => say('Mostly groceries.')]);
    const id = await newChat();
    await ask(id, 'What did I spend last month?');
    await ask(id, 'On what?');
    const sent = requests[1]!.messages.map((message) => (message.content as { text?: string }[])[0]?.text);
    expect(sent).toEqual(['What did I spend last month?', 'About $370.', 'On what?']);
    expect((await conversation(id)).title).toBe('What did I spend last month?');
  });

  test('conversations are listed newest first, and can be deleted', async () => {
    scriptedModel([() => say('Hi.')]);
    const first = await newChat();
    const second = await newChat();
    await ask(first, 'hello');
    const { conversations } = (await (await call('/api/ai/chat')).json()) as { conversations: { id: number }[] };
    expect(conversations.map((chat) => chat.id)).toEqual([first, second]);
    expect((await call(`/api/ai/chat/${first}`, { method: 'DELETE' })).status).toBe(200);
    expect((await call(`/api/ai/chat/${first}`)).status).toBe(404);
    expect(await backend.db.query('SELECT 1 FROM chat_messages')).toMatchObject({ rows: [] });
  });

  test('reading conversations never calls the model', async () => {
    const requests = scriptedModel([]);
    const id = await newChat();
    await call('/api/ai/chat');
    await call(`/api/ai/chat/${id}`);
    await call('/api/ai/chat/config');
    expect(requests).toEqual([]);
  });
});

describe('PRIVACY: what the chat sends the model', () => {
  test('no account numbers, bank ids, database ids or the account holder’s name — in any request', async () => {
    const lookups: [string, object][] = [
      ['find_transactions', { limit: 100 }],
      ['spending_summary', { start: addDaysISO(today, -90), end: today }],
      ['balance_history', { start: addDaysISO(today, -30), end: today, account: 'all' }],
      ['forecast', { months: 2, account: 'all' }],
      ['debts', {}],
      ['recurring', {}],
    ];
    const requests = scriptedModel([...lookups.map(([name, input]) => () => lookUp(name, input)), () => say('Done.')]);
    const id = await newChat();
    await ask(id, 'Tell me everything.');

    expect(requests).toHaveLength(lookups.length + 1);
    expect(toolResults(requests.at(-1)!).every((result) => !('error' in result))).toBe(true);
    // Everything but the tool definitions, which are fixed text.
    const everything = JSON.stringify(requests.map(({ tools: _tools, ...rest }) => rest));
    for (const secret of ['4821', '7390', '5512', 'ACT-SECRET', 'JANE DOE', '866-555-0100']) expect(everything).not.toContain(secret);
    expect(everything).not.toMatch(/"(accountId|transactionId|ruleId)"/);
    expect(everything).not.toMatch(/"id":\s*\d/);
    // …while still naming things well enough to be useful.
    expect(everything).toContain('Northwind Bank – CHECKING');
    expect(everything).toContain('Costco');
  });
});

describe('bounds and failures', () => {
  test(`at most ${MAX_LOOKUP_ROUNDS} rounds of lookups; then the model must answer with what it has`, async () => {
    const requests = scriptedModel([
      ...Array.from({ length: MAX_LOOKUP_ROUNDS }, (_, i) => () => lookUp('calculate', { expression: `${i} + 1` }, `call-${i}`)),
      (request) => {
        expect(request.toolChoice).toBe('none');
        return say('Here is what I found.');
      },
    ]);
    const id = await newChat();
    await ask(id, 'Keep looking');
    expect(requests).toHaveLength(MAX_LOOKUP_ROUNDS + 1);
    expect((await conversation(id)).messages.at(-1)).toMatchObject({ text: 'Here is what I found.' });
  });

  test('a model error is shown in its own words; anything else never is — and the chat carries on', async () => {
    scriptedModel([
      () => {
        throw new AiError('rate-limit', 'Bedrock rate limit reached — wait a minute and run the analysis again.');
      },
      () => {
        throw new Error('postgres://user:secret@host failed');
      },
      () => say('Back again.'),
    ]);
    const id = await newChat();
    await ask(id, 'First try');
    expect(await conversation(id)).toMatchObject({ status: 'error', error: expect.stringContaining('rate limit') });
    await ask(id, 'Second try');
    const failed = await conversation(id);
    expect(failed.error).toBe('The chat hit an unexpected error. Try asking again.');
    expect(JSON.stringify(failed)).not.toContain('secret');
    await ask(id, 'Third try');
    expect(await conversation(id)).toMatchObject({ status: 'idle', messages: expect.arrayContaining([expect.objectContaining({ text: 'Back again.' })]) });
  });

  test('one reply at a time; a conversation being answered cannot be deleted', async () => {
    let release!: () => void;
    scriptedModel([() => new Promise((resolve) => (release = () => resolve(say('Done.'))))]);
    const id = await newChat();
    await post(`/api/ai/chat/${id}/messages`, { text: 'Slow question' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await post(`/api/ai/chat/${id}/messages`, { text: 'Another' })).status).toBe(409);
    expect((await call(`/api/ai/chat/${id}`, { method: 'DELETE' })).status).toBe(409);
    release();
    await backend.chat.whenIdle();
    expect((await conversation(id)).status).toBe('idle');
  });

  test('without an AI service nothing is stored and the reason is given', async () => {
    fakeAi.client = null;
    const id = await newChat();
    const refused = await post(`/api/ai/chat/${id}/messages`, { text: 'Hello?' });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ message: expect.stringContaining('Settings › AI') });
    expect((await conversation(id)).messages).toEqual([]);
  });

  test('an empty or overlong question is refused', async () => {
    scriptedModel([]);
    const id = await newChat();
    expect((await post(`/api/ai/chat/${id}/messages`, { text: '   ' })).status).toBe(400);
    expect((await post(`/api/ai/chat/${id}/messages`, { text: 'x'.repeat(8_001) })).status).toBe(400);
  });

  test('a reply cut off by a restart is marked, not left "running"', async () => {
    const id = await newChat();
    await backend.db.query(`UPDATE chat_conversations SET status = 'running', progress = 'Thinking…' WHERE id = $1`, [id]);
    await backend.chat.failInterrupted();
    expect(await conversation(id)).toMatchObject({ status: 'error', error: expect.stringContaining('stopped') });
  });
});

describe('the system prompt', () => {
  test("the user's instructions follow the app's own, which win on accuracy", async () => {
    const requests = scriptedModel([() => say('Ahoy.')]);
    await backend.repos.saveSettings({ lowBalanceThresholdCents: 0, chatInstructions: 'Answer like a pirate. Keep it short.' });
    const config = (await (await call('/api/ai/chat/config')).json()) as ChatConfig;
    expect(config).toEqual({ builtInPrompt: BUILT_IN_PROMPT, maxInstructionsLength: 16_000 });

    const id = await newChat();
    await ask(id, 'Hi');
    const { system } = requests[0]!;
    expect(system.indexOf(BUILT_IN_PROMPT)).toBe(0);
    expect(system).toContain('<user_instructions>\nAnswer like a pirate. Keep it short.\n</user_instructions>');
    expect(system).toContain('never invent or estimate a figure');
  });

  test('the model picked in Settings is the one that answers', async () => {
    scriptedModel([() => say('Hello.')]);
    await backend.repos.saveSettings({ lowBalanceThresholdCents: 0, aiModel: 'anthropic.claude-sonnet-5' });
    const id = await newChat();
    await ask(id, 'Hi');
    expect((await conversation(id)).messages.at(-1)).toMatchObject({ modelName: 'Claude Sonnet 5' });
  });

  test('a system prompt that is too long is refused', async () => {
    const saved = await post('/api/rpc/saveSettings', { args: [{ lowBalanceThresholdCents: 0, chatInstructions: 'x'.repeat(16_001) }] });
    expect(saved.status).toBe(400);
  });
});

describe('on OpenAI', () => {
  /** Every assistant call is answered by a tool message before anything else is said — OpenAI refuses the request otherwise. */
  const unansweredCalls = (messages: OpenAI.Chat.ChatCompletionMessageParam[]) => {
    const open = new Set<string>();
    const problems: string[] = [];
    for (const message of messages) {
      if (message.role === 'tool') open.delete(message.tool_call_id);
      else {
        if (open.size > 0) problems.push(`${[...open].join(', ')} unanswered before a ${message.role} message`);
        open.clear();
        if (message.role === 'assistant') for (const toolCall of message.tool_calls ?? []) open.add(toolCall.id);
      }
    }
    return problems;
  };

  test('a conversation with lookups is sent as a valid OpenAI history, question after question', async () => {
    const completion = (message: Partial<OpenAI.Chat.ChatCompletionMessage>, finish_reason: string) =>
      ({ id: 'c', object: 'chat.completion', created: 0, model: 'gpt-5', choices: [{ index: 0, finish_reason, logprobs: null, message: { role: 'assistant', content: null, refusal: null, ...message } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }) as OpenAI.Chat.ChatCompletion;
    const create = vi.fn(async (params: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming) => {
      const last = params.messages.at(-1)!;
      // A question is answered by a lookup first; the lookup's result, by words.
      if (last.role === 'user' && params.tool_choice !== 'none') {
        return completion({ content: 'Let me check.', tool_calls: [{ id: `call_${create.mock.calls.length}`, type: 'function', function: { name: 'calculate', arguments: '{"expression":"2+2"}' } }] }, 'tool_calls');
      }
      return completion({ content: 'It comes to 4.' }, 'stop');
    });
    fakeAi.client = createOpenAiAi({ apiKey: 'k', model: 'gpt-5' }, { chat: { completions: { create } } } as never);

    const id = await newChat();
    await ask(id, 'What is two plus two?');
    await ask(id, 'And again?');
    const last = create.mock.calls.at(-1)![0].messages;
    expect(last.map((message) => message.role)).toEqual(['system', 'user', 'assistant', 'tool', 'assistant', 'user', 'assistant', 'tool']);
    for (const call of create.mock.calls) expect(unansweredCalls(call[0].messages)).toEqual([]);
    expect((await conversation(id)).messages.at(-1)).toMatchObject({ role: 'assistant', text: expect.stringContaining('It comes to 4.') });
  });
});

describe('Cal: what the picture follows', () => {
  test('each step of a reply is stored for the picture — thinking, then the lookups (named) while they’re read — beside the caption', async () => {
    const seen: Pick<ChatConversation, 'progress' | 'step' | 'lookupNames'>[] = [];
    const id = await newChat();
    const look = async () => {
      const { progress, step, lookupNames } = await conversation(id);
      seen.push({ progress, step, lookupNames });
    };
    scriptedModel([
      async () => {
        await look();
        return { ...lookUp('find_transactions', { text: 'costco' }), content: [...lookUp('find_transactions', { text: 'costco' }).content, ...lookUp('calculate', { expression: '1+1' }, 'call-2').content] };
      },
      async () => {
        await look();
        return say('<mood>neutral</mood>Done.');
      },
    ]);
    await ask(id, 'Costco?');
    expect(seen).toEqual([
      { progress: 'Thinking…', step: 'thinking' },
      { progress: 'Reading what it found…', step: 'reading', lookupNames: ['find_transactions', 'calculate'] },
    ]);
    const done = await conversation(id);
    expect(done.step).toBeUndefined();
    expect(done.lookupNames).toBeUndefined();
  });

  test('the mood tag is taken out of the answer; missing or unknown is neutral', async () => {
    scriptedModel([() => say('<mood>pleased</mood>\nYou’re $200 under budget this month.'), () => say('No tag here.'), () => say('<mood>ecstatic</mood>Wow.')]);
    const id = await newChat();
    await ask(id, 'How am I doing?');
    await ask(id, 'And?');
    await ask(id, 'Really?');
    const answers = (await conversation(id)).messages.filter((message) => message.role === 'assistant');
    expect(answers.map(({ text, mood }) => ({ text, mood }))).toEqual([
      { text: 'You’re $200 under budget this month.', mood: 'pleased' },
      { text: 'No tag here.', mood: 'neutral' },
      { text: 'Wow.', mood: 'neutral' },
    ]);
  });

  test('good news is never smiled over when that reply’s lookups found an overdraft ahead or a budget over: pleased becomes calm', async () => {
    // A big bill every week from three days on: checking runs below zero.
    await backend.repos.createRule({ accountId: checking, description: 'Contoso Rent', amountCents: -500_000, frequency: { kind: 'weekly', intervalWeeks: 1 }, startDate: addDaysISO(today, 3), createdAt: '' });
    scriptedModel([() => lookUp('forecast', {}), () => say('<mood>pleased</mood>Looking great!'), () => say('<mood>pleased</mood>All good!')]);
    const id = await newChat();
    await ask(id, 'How does next month look?');
    // A reply with no lookups keeps its mood.
    await ask(id, 'Thanks!');
    expect((await conversation(id)).messages.filter((message) => message.role === 'assistant').map((message) => message.mood)).toEqual(['calm', 'pleased']);

    // Groceries over this month's $10 budget (a purchase today: always this month).
    await backend.repos.createTransaction({ accountId: checking, date: today, description: 'CORNER MARKET', amountCents: -5_000, category: 'Groceries', source: 'manual', createdAt: '' });
    await backend.repos.saveSettings({ ...(await backend.repos.getSettings()), budgets: [{ id: 'b-food', name: 'Food', monthlyLimitCents: 1_000, rule: { categories: ['Groceries'] } }] });
    scriptedModel([() => lookUp('spending_summary', { start: today.slice(0, 8) + '01', end: today }), () => say('<mood>pleased</mood>Nice month!')]);
    const other = await newChat();
    await ask(other, 'How’s this month?');
    expect((await conversation(other)).messages.at(-1)!.mood).toBe('calm');
  });

  test('PRIVACY: Cal’s photo and clips never reach the model — no picture, no bytes, no address', async () => {
    const photo = new Uint8Array(64);
    photo.set([0xff, 0xd8, 0xff, 0xe0, 0x43, 0x41, 0x4c]);
    await call('/api/cal/media/photo', { method: 'POST', body: photo });
    const requests = scriptedModel([() => lookUp('calculate', { expression: '2*3' }), () => say('<mood>neutral</mood>6.')]);
    const id = await newChat();
    await ask(id, 'Two times three?');
    const sent = JSON.stringify(requests);
    expect(sent).not.toMatch(/"type":"image"|cal\/media|cal_media/);
    expect(sent).not.toContain(Buffer.from(photo).toString('base64').slice(0, 12));
  });

  test('an empty chat’s three questions come from the data — worked out by the app, never the model', async () => {
    const requests = scriptedModel([]);
    const questions = async () => ((await (await call('/api/ai/chat/suggestions')).json()) as { questions: string[] }).questions;
    // Last month's biggest category, the card owed, and no bills scheduled yet.
    const lastMonth = addDaysISO(`${today.slice(0, 8)}01`, -10);
    await backend.repos.createTransaction({ accountId: checking, date: lastMonth, description: 'BISTRO NORTHWIND', amountCents: -90_000, category: 'Dining & Takeout', source: 'simplefin', createdAt: '' });
    expect(await questions()).toEqual([
      'How much did I spend on dining & takeout last month?',
      'What is safe to spend until my next paycheck?',
      'When will my debts be paid off, and what would $100 extra a month change?',
    ]);
    await backend.repos.createRule({ accountId: checking, description: 'Phone Co', amountCents: -6_000, frequency: { kind: 'weekly', intervalWeeks: 1 }, startDate: addDaysISO(today, 2), createdAt: '' });
    expect((await questions())[1]).toBe('What bills are due in the next two weeks?');
    expect(requests).toHaveLength(0);
  });

  test('REGRESSION: an answer that is only the hidden mood tag is no answer — said as an error, not a blank reply', async () => {
    scriptedModel([() => say('<mood>neutral</mood>')]);
    const id = await newChat();
    await ask(id, 'Anything?');
    expect(await conversation(id)).toMatchObject({ status: 'error', error: 'The model gave no answer. Try asking again.' });
  });
});
