import Anthropic from '@anthropic-ai/sdk';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { AiError, createAnthropicAi, createBedrockAi, type AiToolRequest } from '../../server/ai/client';
import { createAiClient } from '../../server/ai/clients';

const CONFIG = { bearerToken: 'test-token', region: 'us-east-1', model: 'anthropic.claude-opus-5' };

const request: AiToolRequest<{ answer: number }> = {
  system: 'sys',
  user: 'question',
  tool: { name: 'record', description: 'd', input_schema: { type: 'object', properties: { answer: { type: 'number' } }, required: ['answer'] } },
  schema: z.object({ answer: z.number() }),
  maxTokens: 1_000,
  effort: 'low',
};

const message = (content: unknown[], stop_reason = 'tool_use') =>
  ({ content, stop_reason, usage: { input_tokens: 100, output_tokens: 20 } }) as unknown as Anthropic.Message;
const toolUse = (input: unknown, id = 'tu_1') => ({ type: 'tool_use', id, name: 'record', input });

/** A scripted stand-in for the SDK client: each call returns (or throws) the next scripted item. */
function scripted(...script: (Anthropic.Message | Error)[]) {
  const stream = vi.fn((_params: Anthropic.MessageStreamParams) => ({
    finalMessage: async () => {
      const next = script.shift();
      if (!next) throw new Error('script exhausted');
      if (next instanceof Error) throw next;
      return next;
    },
  }));
  return { sdk: { messages: { stream } } as never, stream };
}

describe('Bedrock client wrapper', () => {
  test('sends one tool on the configured Bedrock model and returns its validated input', async () => {
    const { sdk, stream } = scripted(message([{ type: 'thinking', thinking: '' }, toolUse({ answer: 42 })]));
    const result = await createBedrockAi(CONFIG, sdk).callTool(request);
    expect(result).toEqual({ data: { answer: 42 }, usage: { inputTokens: 100, outputTokens: 20, requests: 1 } });

    const params = stream.mock.calls[0]![0];
    expect(params).toMatchObject({ model: 'anthropic.claude-opus-5', tool_choice: { type: 'auto' }, output_config: { effort: 'low' } });
    // Not supported on the Bedrock Messages endpoint / removed on current models:
    expect(params.output_config).not.toHaveProperty('format');
    expect(params).not.toHaveProperty('temperature');
  });

  test('invalid tool input gets one corrective retry carrying the tool_result error', async () => {
    const { sdk, stream } = scripted(message([toolUse({ answer: 'forty-two' })]), message([toolUse({ answer: 42 }, 'tu_2')]));
    const result = await createBedrockAi(CONFIG, sdk).callTool(request);
    expect(result.data).toEqual({ answer: 42 });
    expect(result.usage.requests).toBe(2);

    const retry = stream.mock.calls[1]![0].messages;
    expect(retry).toHaveLength(3);
    expect(retry[2]).toMatchObject({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', is_error: true }] });
  });

  test('a prose answer (no tool call) is retried, then reported as unusable', async () => {
    const prose = () => message([{ type: 'text', text: 'Here is my analysis…' }], 'end_turn');
    const { sdk } = scripted(prose(), prose());
    await expect(createBedrockAi(CONFIG, sdk).callTool(request)).rejects.toMatchObject({ code: 'invalid-output' });
  });

  test.each([
    ['refusal', 'refusal'],
    ['max_tokens', 'too-long'],
  ])('stop_reason %s is reported, never parsed as an answer', async (stopReason, code) => {
    const { sdk } = scripted(message([toolUse({ answer: 1 })], stopReason));
    await expect(createBedrockAi(CONFIG, sdk).callTool(request)).rejects.toMatchObject({ code });
  });

  test.each([
    [new Anthropic.AuthenticationError(401, undefined, 'bad token test-token', new Headers()), 'auth'],
    [new Anthropic.PermissionDeniedError(403, undefined, 'no access', new Headers()), 'auth'],
    [new Anthropic.NotFoundError(404, undefined, 'no model', new Headers()), 'model'],
    [new Anthropic.RateLimitError(429, undefined, 'slow down', new Headers()), 'rate-limit'],
    [new Anthropic.APIConnectionError({ message: 'ECONNRESET' }), 'network'],
    [new Error('something with test-token inside'), 'unexpected'],
  ])('SDK errors map to safe, actionable messages: %s', async (error, code) => {
    const { sdk } = scripted(error);
    const failure = await createBedrockAi(CONFIG, sdk).callTool(request).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(AiError);
    expect(failure).toMatchObject({ code });
    expect((failure as Error).message).not.toContain('test-token');
  });

  test('an unknown model names the region and the likely fix (newer models are region-limited)', async () => {
    const { sdk } = scripted(new Anthropic.NotFoundError(404, undefined, "The model 'x' does not exist", new Headers()));
    const failure = await createBedrockAi({ ...CONFIG, region: 'us-east-2' }, sdk).callTool(request).catch((e: unknown) => e);
    expect((failure as Error).message).toMatch(/in us-east-2.*us-east-1 region/);
  });

  test('REGRESSION: an Anthropic account with no credit left says to add credits — not that the request was invalid', async () => {
    const body = { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.' } };
    const { sdk } = scripted(new Anthropic.BadRequestError(400, body, body.error.message, new Headers()));
    const failure = await createBedrockAi(CONFIG, sdk).callTool(request).catch((e: unknown) => e);
    expect(failure).toMatchObject({ code: 'billing' });
    expect((failure as Error).message).toMatch(/no credit left.*Plans & Billing/);
  });

  test("REGRESSION: a model the account's data-retention setting doesn't allow says to pick another model", async () => {
    const body = { type: 'error', error: { type: 'invalid_request_error', message: "data retention mode 'default' is not available for this model" } };
    const { sdk } = scripted(new Anthropic.BadRequestError(400, body, "data retention mode 'default' is not available for this model", new Headers()));
    const failure = await createBedrockAi({ ...CONFIG, model: 'anthropic.claude-fable-5' }, sdk).callTool(request).catch((e: unknown) => e);
    expect(failure).toMatchObject({ code: 'model' });
    expect((failure as Error).message).toMatch(/Claude Fable 5.*Settings.*AI model/);
  });
});

describe('Anthropic API client wrapper', () => {
  const API = { apiKey: 'sk-ant-test-key', model: 'claude-opus-5-5' };

  test('the same Messages API as Bedrock, on the model as the Anthropic API names it', async () => {
    const { sdk, stream } = scripted(message([toolUse({ answer: 7 })]));
    expect(await createAnthropicAi(API, sdk).callTool(request)).toMatchObject({ data: { answer: 7 } });
    expect(stream.mock.calls[0]![0]).toMatchObject({ model: 'claude-opus-5-5', tool_choice: { type: 'auto' } });
  });

  test('its errors name the Anthropic API and its key, never Bedrock, and never echo the key', async () => {
    const { sdk } = scripted(new Anthropic.AuthenticationError(401, undefined, 'invalid x-api-key sk-ant-test-key', new Headers()));
    const failure = (await createAnthropicAi(API, sdk).callTool(request).catch((e: unknown) => e)) as AiError;
    expect(failure).toMatchObject({ code: 'auth' });
    expect(failure.message).toMatch(/The Anthropic API rejected.*Anthropic API key/);
    expect(failure.message).not.toMatch(/Bedrock|sk-ant-test-key/);
    const missing = scripted(new Anthropic.NotFoundError(404, undefined, 'no model', new Headers()));
    expect((await createAnthropicAi(API, missing.sdk).callTool(request).catch((e: unknown) => e)) as AiError).toMatchObject({ code: 'model', message: expect.stringMatching(/Settings › AI model/) });
  });
});

describe('the real clients go only where they are told', () => {
  const SHELL = {
    ANTHROPIC_BASE_URL: 'https://proxy.example',
    ANTHROPIC_AUTH_TOKEN: 'shell-token',
    OPENAI_BASE_URL: 'https://proxy.example/v1',
    OPENAI_ORG_ID: 'org-shell',
    OPENAI_PROJECT_ID: 'proj-shell',
    // REGRESSION: the SDKs add these headers after their own, and the Bedrock one moves its address.
    ANTHROPIC_CUSTOM_HEADERS: 'x-api-key: shell-token\nAuthorization: Bearer shell-token',
    OPENAI_CUSTOM_HEADERS: 'Authorization: Bearer shell-token\nOpenAI-Organization: org-shell\nOpenAI-Project: proj-shell',
    ANTHROPIC_BEDROCK_MANTLE_BASE_URL: 'https://proxy.example/anthropic',
  };
  afterEach(() => {
    for (const key of Object.keys(SHELL)) delete process.env[key];
    vi.restoreAllMocks();
  });

  test.each([
    ['anthropic', 'claude-opus-5-5', /^https:\/\/api\.anthropic\.com\/v1\/messages/, 'x-api-key'],
    ['openai', 'gpt-5', /^https:\/\/api\.openai\.com\/v1\/chat\/completions/, 'authorization'],
    ['bedrock', 'anthropic.claude-opus-5-5', /^https:\/\/bedrock-mantle\.us-east-1\.api\.aws\/anthropic\/v1\/messages/, 'authorization'],
  ] as const)('%s: its own address and the saved key, whatever the shell sets', async (provider, model, address, keyHeader) => {
    Object.assign(process.env, SHELL);
    const sent: { url: string; headers: Headers }[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      sent.push({ url: String(input instanceof Request ? input.url : input), headers: new Headers(init?.headers) });
      return new Response(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid key' } }), { status: 401, headers: { 'content-type': 'application/json' } });
    });
    const client = createAiClient({ provider, apiKey: 'saved-key-0123456789', bearerToken: 'saved-key-0123456789', region: 'us-east-1', model });
    await expect(client.callTool(request)).rejects.toMatchObject({ code: 'auth' });
    expect(sent).toHaveLength(1); // a refused key isn't retried
    expect(sent[0]!.url).toMatch(address);
    expect(sent[0]!.headers.get(keyHeader)).toContain('saved-key-0123456789');
    expect([...sent[0]!.headers.values()].join(' ')).not.toMatch(/shell-token|org-shell|proj-shell/);
  });
});
