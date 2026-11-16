import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { createAiProvider } from '../../server/ai/models';
import { updateEnvFile } from '../../server/envFile';
import { aiConfigured, loadAiConfig } from '../../server/env';
import { aiConnectionRequest } from '../../server/validation';
import { modelDisplayName, modelForProvider } from '../../src/services/aiModels';
import { getDemoBackend, getTestBackend } from '../support/backend';

const envFile = (content = '') => {
  const path = join(mkdtempSync(join(tmpdir(), 'budget-ai-')), '.env');
  writeFileSync(path, content);
  return path;
};

afterEach(() => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.OPENAI_API_KEY;
});

describe('loadAiConfig — which service, and its key', () => {
  test('AI_PROVIDER decides; without it, the first service that has a key (Anthropic, OpenAI, then Bedrock)', () => {
    expect(loadAiConfig(envFile('OPENAI_API_KEY=sk-test-openai-key-123456\n'))).toMatchObject({ provider: 'openai', keys: { openai: 'sk-test-openai-key-123456' }, model: 'gpt-5' });
    expect(loadAiConfig(envFile('OPENAI_API_KEY=sk-o\nANTHROPIC_API_KEY=sk-ant-a\n'))).toMatchObject({ provider: 'anthropic', keys: { anthropic: 'sk-ant-a', openai: 'sk-o' }, model: 'claude-opus-5-5' });
    expect(loadAiConfig(envFile('AI_PROVIDER=openai\nOPENAI_API_KEY=sk-o\nANTHROPIC_API_KEY=sk-ant-a\n'))).toMatchObject({ provider: 'openai' });
    expect(loadAiConfig(envFile('AWS_BEARER_TOKEN_BEDROCK=bedrock-token\n'))).toMatchObject({ provider: 'bedrock', keys: { bedrock: 'bedrock-token' }, model: 'anthropic.claude-opus-5' });
    expect(loadAiConfig(envFile('AI_PROVIDER=nonsense\n')).provider).toBe('bedrock');
  });

  test('an Anthropic or OpenAI key exported in the shell is NOT used — only the one saved for this app', () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-from-the-shell';
    process.env.OPENAI_API_KEY = 'sk-from-the-shell';
    const config = loadAiConfig(envFile('AI_PROVIDER=anthropic\n'));
    expect(config).toMatchObject({ provider: 'anthropic', keys: {} });
    expect(loadAiConfig(envFile('')).provider).toBe('bedrock');
  });

  test('REGRESSION: what Settings saved wins over the shell — a Bedrock key there is never used, a region only when .env names none', () => {
    const shell = { AWS_BEARER_TOKEN_BEDROCK: 'shell-token', AWS_REGION: 'eu-west-1' };
    expect(aiConfigured(loadAiConfig(envFile(''), shell))).toBe(false);
    expect(loadAiConfig(envFile(''), shell)).toMatchObject({ keys: {}, region: 'eu-west-1' });
    expect(loadAiConfig(envFile('AWS_BEARER_TOKEN_BEDROCK=saved-token\nAWS_REGION=us-west-2\n'), shell)).toMatchObject({ keys: { bedrock: 'saved-token' }, region: 'us-west-2' });
    // "Remove key" leaves an empty line: removed, whatever the shell exports.
    expect(aiConfigured(loadAiConfig(envFile('AWS_BEARER_TOKEN_BEDROCK=\n'), shell))).toBe(false);
    // A region that isn't one never reaches an address.
    expect(loadAiConfig(envFile('AWS_REGION=evil.example/x?\n'), {}).region).toBe('us-east-1');
    expect(loadAiConfig(envFile(''), { AWS_REGION: 'evil.example/x?' }).region).toBe('us-east-1');
  });
});

describe('a model chosen on one service, used on another', () => {
  test('Claude keeps its name across Bedrock and the Anthropic API; GPT and Claude never stand in for each other', () => {
    expect(modelForProvider('anthropic.claude-opus-5-5', 'anthropic')).toBe('claude-opus-5-5');
    expect(modelForProvider('claude-opus-5-5', 'bedrock')).toBe('anthropic.claude-opus-5-5');
    expect(modelForProvider('us.anthropic.claude-sonnet-5-5', 'bedrock')).toBe('us.anthropic.claude-sonnet-5-5');
    expect(modelForProvider('anthropic.claude-opus-5-5', 'openai')).toBeNull();
    expect(modelForProvider('gpt-5', 'anthropic')).toBeNull();
    expect(modelForProvider('gpt-5', 'openai')).toBe('gpt-5');
    expect([modelDisplayName('claude-opus-5-5'), modelDisplayName('gpt-5.1')]).toEqual(['Claude Opus 5.5', 'GPT-5.1']);
    // Bedrock's version suffix means nothing to the Anthropic API.
    expect(modelForProvider('us.anthropic.claude-sonnet-4-20250514-v1:0', 'anthropic')).toBe('claude-sonnet-4-20250514');
  });
});

describe('saving the connection (Settings › AI connection)', () => {
  const listing = (ids: string[], ok = true) =>
    async (url: string) => {
      if (!ok) return new Response(JSON.stringify({ error: { type: 'authentication_error', message: 'invalid x-api-key' } }), { status: 401, headers: { 'content-type': 'application/json' } });
      const body = url.includes('anthropic.com')
        ? { data: ids.map((id) => ({ id, type: 'model', display_name: id, created_at: '2026-01-01T00:00:00Z' })), has_more: false, first_id: ids[0], last_id: ids.at(-1) }
        : { object: 'list', data: ids.map((id) => ({ id, object: 'model', created: 0, owned_by: 'openai' })) };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    };
  const providerFor = (envPath: string, chosen?: string, fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = listing(['claude-opus-5-5', 'claude-sonnet-5-5'])) => {
    const calls: string[] = [];
    const ai = createAiProvider({
      loadConfig: (pending) => loadAiConfig(envPath, {}, pending),
      chosen: async () => ({ model: chosen, prompts: {} }),
      createClient: ({ model }) => ({ model, callTool: async () => ({ data: {} as never, usage: { inputTokens: 0, outputTokens: 0, requests: 0 } }) }),
      saveConfig: (values) => updateEnvFile(envPath, values),
      fetchImpl: (url, init) => {
        calls.push(url);
        return fetchImpl(url, init);
      },
    });
    return { ai, calls };
  };

  test('writes the service and its key to .env, checks the key with a free model listing, and never hands the key back', async () => {
    const envPath = envFile('GMAIL_ADDRESS=pat@example.com\n');
    const { ai, calls } = providerFor(envPath, 'anthropic.claude-opus-5-5');
    const result = await ai.saveConnection({ provider: 'anthropic', apiKey: 'sk-ant-test-key-0123456789' });
    expect(result).toEqual({
      saved: true,
      status: { provider: 'anthropic', serviceName: 'the Anthropic API', configured: true, savedKeys: ['anthropic'], model: 'claude-opus-5-5', modelName: 'Claude Opus 5.5', region: 'us-east-1' },
    });
    expect(JSON.stringify(result)).not.toContain('sk-ant-test-key');
    const env = readFileSync(envPath, 'utf8');
    expect(env).toContain('AI_PROVIDER=anthropic');
    expect(env).toContain('ANTHROPIC_API_KEY=sk-ant-test-key-0123456789');
    expect(env).toContain('GMAIL_ADDRESS=pat@example.com'); // the rest of .env is kept
    expect(calls).toEqual([expect.stringMatching(/^https:\/\/api\.anthropic\.com\/v1\/models/)]);
    expect((await ai.listModels()).models.map((model) => model.id)).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5']);
    expect(calls).toHaveLength(1); // the check's listing is the picker's too
  });

  test('REGRESSION: a key the service refuses is not saved — a working one stays in use', async () => {
    const envPath = envFile('AI_PROVIDER=anthropic\nANTHROPIC_API_KEY=sk-ant-good-0123456789\n');
    const refused = providerFor(envPath, undefined, listing([], false));
    expect(await refused.ai.saveConnection({ provider: 'anthropic', apiKey: 'sk-ant-typo-0123456789' })).toMatchObject({
      saved: false,
      problem: expect.stringMatching(/didn't accept the API key/),
      status: { provider: 'anthropic', configured: true },
    });
    expect(readFileSync(envPath, 'utf8')).toMatch(/^ANTHROPIC_API_KEY=sk-ant-good-0123456789$/m);

    // A service that can't be reached says nothing about the key: it is saved, and that is said.
    const offline = providerFor(envFile(), undefined, async () => Promise.reject(new TypeError('fetch failed')));
    expect(await offline.ai.saveConnection({ provider: 'openai', apiKey: 'sk-openai-key-0123456789' })).toMatchObject({
      saved: true,
      problem: expect.stringMatching(/Couldn't reach OpenAI/),
      status: { provider: 'openai', configured: true },
    });
  });

  test('REGRESSION: choosing a service with no key saved changes nothing — the one connected keeps working', async () => {
    const envPath = envFile('AI_PROVIDER=anthropic\nANTHROPIC_API_KEY=sk-ant-saved-0123456789\n');
    const { ai, calls } = providerFor(envPath);
    expect(await ai.saveConnection({ provider: 'openai' })).toMatchObject({
      saved: false,
      problem: expect.stringMatching(/OpenAI API key/),
      status: { provider: 'anthropic', configured: true, savedKeys: ['anthropic'] },
    });
    expect(readFileSync(envPath, 'utf8')).toMatch(/^AI_PROVIDER=anthropic$/m);
    expect(calls).toEqual([]);
  });

  test('REGRESSION: a key saved for web search only (Shop Local) keeps the service in use — even with no AI_PROVIDER line, where a new key used to switch services by itself', async () => {
    const envPath = envFile('AWS_BEARER_TOKEN_BEDROCK=bedrock-token-0123456789\n');
    const { ai, calls } = providerFor(envPath);
    expect(await ai.saveConnection({ provider: 'anthropic', apiKey: 'sk-ant-search-0123456789', use: false })).toMatchObject({
      saved: true,
      status: { provider: 'bedrock', configured: true, savedKeys: ['anthropic', 'bedrock'] },
    });
    const env = readFileSync(envPath, 'utf8');
    expect(env).toMatch(/^AI_PROVIDER=bedrock$/m);
    expect(env).toMatch(/^ANTHROPIC_API_KEY=sk-ant-search-0123456789$/m);
    // The key was checked against its own service.
    expect(calls).toEqual([expect.stringMatching(/^https:\/\/api\.anthropic\.com\/v1\/models/)]);

    // With nothing set up yet, the new key's service is the one to use.
    const fresh = providerFor(envFile());
    expect((await fresh.ai.saveConnection({ provider: 'anthropic', apiKey: 'sk-ant-only-0123456789', use: false })).status).toMatchObject({ provider: 'anthropic', configured: true });
  });

  test('OpenAI lists only the chat models this app can use', async () => {

    const openai = providerFor(
      envFile(),
      'anthropic.claude-opus-5-5',
      listing(['gpt-5', 'gpt-5-mini', 'gpt-4o-realtime-preview', 'text-embedding-3-large', 'dall-e-3', 'o3', 'o3-pro', 'gpt-5-chat-latest', 'gpt-3.5-turbo-instruct']),
    );
    const saved = await openai.ai.saveConnection({ provider: 'openai', apiKey: 'sk-openai-key-0123456789' });
    // The Claude model chosen earlier doesn't apply on OpenAI: its default does.
    expect(saved.status).toMatchObject({ provider: 'openai', model: 'gpt-5', modelName: 'GPT-5' });
    expect((await openai.ai.listModels()).models.map((model) => model.id).sort()).toEqual(['gpt-5', 'gpt-5-mini', 'o3']);
  });

  test('switching back to a service whose key is saved needs no key; removing forgets it', async () => {
    const envPath = envFile('ANTHROPIC_API_KEY=sk-ant-saved-0123456789\nOPENAI_API_KEY=sk-openai-saved-0123456789\nAI_PROVIDER=openai\n');
    const { ai } = providerFor(envPath);
    expect((await ai.saveConnection({ provider: 'anthropic' })).status).toMatchObject({ provider: 'anthropic', configured: true });
    const removed = await ai.removeConnection('anthropic');
    expect(removed).toMatchObject({ provider: 'openai', configured: true }); // the next service with a key takes over
    expect(readFileSync(envPath, 'utf8')).toMatch(/^ANTHROPIC_API_KEY=$/m);
  });

  test('Bedrock keeps its region, which can be changed on its own', async () => {
    const envPath = envFile();
    const { ai, calls } = providerFor(envPath, undefined, async () => new Response('{"data":[]}', { status: 200 }));
    await ai.saveConnection({ provider: 'bedrock', apiKey: 'ABSKbedrockkey0123456789', region: 'us-west-2' });
    expect(loadAiConfig(envPath, {})).toMatchObject({ provider: 'bedrock', keys: { bedrock: 'ABSKbedrockkey0123456789' }, region: 'us-west-2' });
    expect((await ai.saveConnection({ provider: 'bedrock', region: 'us-east-1' })).saved).toBe(true);
    expect(loadAiConfig(envPath, {})).toMatchObject({ keys: { bedrock: 'ABSKbedrockkey0123456789' }, region: 'us-east-1' });
    expect(calls.at(-1)).toBe('https://bedrock-mantle.us-east-1.api.aws/v1/models');
  });

  test('a key with spaces, quotes or a line break is refused before it reaches .env', () => {
    for (const apiKey of ['sk-ant-good part\nINJECTED=1', 'sk-ant-"quoted"-0123456789', 'sk ant spaced key 0123456789']) {
      expect(aiConnectionRequest.safeParse({ provider: 'anthropic', apiKey }).success, apiKey).toBe(false);
    }
    expect(aiConnectionRequest.safeParse({ provider: 'bedrock', apiKey: 'ABSKbedrockkey0123456789+/=', region: 'eu-central-1' }).success).toBe(true);
    expect(aiConnectionRequest.safeParse({ provider: 'bedrock', region: 'us east 1' }).success).toBe(false);
  });

  test('REGRESSION: a short-term Bedrock key (long) is accepted', () => {
    const shortTerm = `bedrock-api-key-${'QmVkcm9ja0FQSUtleS1zaG9ydC10ZXJt'.repeat(60)}=`;
    expect(shortTerm.length).toBeGreaterThan(1_500);
    expect(aiConnectionRequest.safeParse({ provider: 'bedrock', apiKey: shortTerm }).success).toBe(true);
    expect(aiConnectionRequest.safeParse({ provider: 'bedrock', apiKey: 'A'.repeat(5_000) }).success).toBe(false);
  });
});

describe('the endpoints', () => {
  const post = async (app: { fetch: (request: Request) => Response | Promise<Response> }, path: string, body: unknown) => {
    const response = await app.fetch(new Request(`http://localhost/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
    return { status: response.status, body: (await response.json()) as { code?: string; message?: string } };
  };

  test('the demo can never change the real setup: no AI key, no email password', async () => {
    const demo = (await getDemoBackend()).app;
    expect(await post(demo, 'ai/connection', { provider: 'anthropic', apiKey: 'sk-ant-test-key-0123456789' })).toMatchObject({ status: 403, body: { code: 'demo' } });
    expect(await post(demo, 'ai/connection/remove', { provider: 'anthropic' })).toMatchObject({ status: 403 });
    expect(await post(demo, 'alerts/gmail/app-password', { address: 'pat@example.com', appPassword: 'abcd efgh ijkl mnop' })).toMatchObject({ status: 403 });
  });

  test('REGRESSION: an OpenAI model with a two-character name (o3) can be chosen and saved', async () => {
    const { app } = await getTestBackend();
    expect(await post(app, 'rpc/saveSettings', { args: [{ lowBalanceThresholdCents: 0, aiModel: 'o3' }] })).toMatchObject({ status: 200 });
  });

  test('without an AI service, the demo says to set one up for your own data — not something the demo refuses', async () => {
    const demo = (await getDemoBackend()).app;
    const { body } = await post(demo, 'ai/reports', { periodStart: '2026-09-01', periodEnd: '2026-09-30' });
    expect(body.message).toMatch(/Back to my data/);
  });

  test('an app password that is not 16 letters is refused, plainly', async () => {
    const { app, envPath } = await getTestBackend();
    const refused = await post(app, 'alerts/gmail/app-password', { address: 'pat@example.com', appPassword: 'abc' });
    expect(refused).toMatchObject({ status: 400, body: { message: expect.stringContaining('16 letters') } });
    expect(readFileSync(envPath, 'utf8')).not.toContain('GMAIL_APP_PASSWORD');
  });
});
