import { beforeEach, describe, expect, test } from 'vitest';
import type { AiClient } from '../../server/ai/client';
import { createAiProvider } from '../../server/ai/models';
import type { AiModelList } from '../../src/types';
import { bedrockUpstream, fakeAi, getTestBackend, resetTestBackend, type TestBackend } from '../support/backend';

const TOKEN = 'bearer-never-shown';
const LISTED = ['anthropic.claude-haiku-4-5', 'anthropic.claude-opus-5-5', 'amazon.titan-text-premier', 'anthropic.claude-opus-5', 'anthropic.claude-sonnet-5'];

function provider(options: { token?: string; env?: string; chosen?: string; answer?: () => Promise<Response> } = {}) {
  const calls: { url: string; init?: RequestInit }[] = [];
  let now = 0;
  const ai = createAiProvider({
    loadConfig: () => {
      const token = 'token' in options ? options.token : TOKEN;
      return { provider: 'bedrock', keys: token ? { bedrock: token } : {}, region: 'us-east-1', model: options.env ?? 'anthropic.claude-opus-5' };
    },
    chosen: async () => ({ ...(options.chosen && { model: options.chosen }), prompts: {} }),
    createClient: ({ model }) => ({ model, callTool: async () => ({ data: {} as never, usage: { inputTokens: 0, outputTokens: 0, requests: 0 } }) }),
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return (options.answer ?? (async () => Response.json({ data: LISTED.map((id) => ({ id })) })))();
    },
    now: () => now,
  });
  return { ai, calls, advance: (ms: number) => (now += ms) };
}

describe('the AI model in effect', () => {
  test('the one picked in Settings outranks .env, which outranks the built-in default', async () => {
    expect((await provider({ env: 'anthropic.claude-opus-5' }).ai.client())?.model).toBe('anthropic.claude-opus-5');
    expect((await provider({ env: 'anthropic.claude-opus-5', chosen: 'anthropic.claude-opus-5-5' }).ai.client())?.model).toBe('anthropic.claude-opus-5-5');
    expect(await provider({ chosen: 'anthropic.claude-opus-5-5' }).ai.describe()).toEqual({
      provider: 'bedrock', serviceName: 'Amazon Bedrock', configured: true, savedKeys: ['bedrock'], model: 'anthropic.claude-opus-5-5', modelName: 'Claude Opus 5.5', region: 'us-east-1',
    });
  });

  test('without a token there is no client, whatever was picked', async () => {
    const { ai } = provider({ token: undefined, chosen: 'anthropic.claude-opus-5-5' });
    expect(ai.configured()).toBe(false);
    expect(await ai.client()).toBeNull();
  });
});

describe('the models Bedrock offers', () => {
  test("only Claude models, newest first, by name, from the region's listing — with the token as a bearer header", async () => {
    const { ai, calls } = provider({ env: 'anthropic.claude-opus-5' });
    const list = await ai.listModels();
    expect(list).toEqual<AiModelList>({
      models: [
        { id: 'anthropic.claude-opus-5-5', name: 'Claude Opus 5.5' },
        { id: 'anthropic.claude-opus-5', name: 'Claude Opus 5' },
        { id: 'anthropic.claude-sonnet-5', name: 'Claude Sonnet 5' },
        { id: 'anthropic.claude-haiku-4-5', name: 'Claude Haiku 4.5' },
      ],
      current: 'anthropic.claude-opus-5',
      defaultModel: 'anthropic.claude-opus-5',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://bedrock-mantle.us-east-1.api.aws/v1/models');
    expect(new Headers(calls[0]!.init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(calls[0]!.url).not.toContain(TOKEN);
  });

  test('asked at most once per ten minutes', async () => {
    const { ai, calls, advance } = provider();
    await ai.listModels();
    advance(9 * 60_000);
    await ai.listModels();
    expect(calls).toHaveLength(1);
    advance(2 * 60_000);
    await ai.listModels();
    expect(calls).toHaveLength(2);
  });

  test('when the list cannot be had, the model in effect is still offered, with a reason that never shows the token', async () => {
    for (const answer of [
      async () => new Response('', { status: 403 }),
      async () => new Response('', { status: 503 }),
      async () => {
        throw new Error(`connect failed for Bearer ${TOKEN}`);
      },
    ]) {
      const list = await provider({ chosen: 'anthropic.claude-opus-5-5', answer }).ai.listModels();
      expect(list.models).toEqual([{ id: 'anthropic.claude-opus-5-5', name: 'Claude Opus 5.5' }]);
      expect(list.problem).toBeTruthy();
      expect(JSON.stringify(list)).not.toContain(TOKEN);
    }
  });

  test('without a token, Bedrock is not asked at all', async () => {
    const { ai, calls } = provider({ token: undefined });
    expect((await ai.listModels()).problem).toMatch(/Connect an AI service in Settings/);
    expect(calls).toEqual([]);
  });
});

describe('the model choice through the API', () => {
  let backend: TestBackend;
  const scripted: AiClient = {
    model: 'anthropic.claude-opus-5',
    callTool: async () => {
      throw new Error('not used');
    },
  };
  const request = (path: string, init?: RequestInit) => backend.app.fetch(new Request(`http://localhost${path}`, init));
  const saveSettings = (settings: object) =>
    request('/api/rpc/saveSettings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ args: [settings] }) });

  beforeEach(async () => {
    await resetTestBackend();
    backend = await getTestBackend();
    fakeAi.client = scripted;
  });

  test('a model saved in Settings is the one reports use and status names', async () => {
    expect((await saveSettings({ lowBalanceThresholdCents: 0, aiModel: 'anthropic.claude-opus-5-5' })).status).toBe(200);
    expect(await (await request('/api/ai/status')).json()).toMatchObject({ model: 'anthropic.claude-opus-5-5', modelName: 'Claude Opus 5.5' });
    expect((await backend.ai.client())?.model).toBe('anthropic.claude-opus-5-5');
  });

  test('GET /api/ai/models lists what Bedrock offers', async () => {
    bedrockUpstream.handler = async () => Response.json({ data: LISTED.map((id) => ({ id })) });
    const list = (await (await request('/api/ai/models')).json()) as AiModelList;
    expect(list.models.map((model) => model.name)).toEqual(['Claude Opus 5.5', 'Claude Opus 5', 'Claude Sonnet 5', 'Claude Haiku 4.5']);
    expect(bedrockUpstream.calls).toHaveLength(1);
  });

  test('anything that is not a model id is refused before it is saved', async () => {
    expect((await saveSettings({ lowBalanceThresholdCents: 0, aiModel: 'anthropic.claude opus; drop' })).status).toBe(400);
    expect((await backend.repos.getSettings()).aiModel).toBeUndefined();
  });
});
