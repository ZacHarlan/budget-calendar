import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import type { AiModelList, AiPromptTexts, AiProviderName, AiStatus } from '../../src/types';
import { isClaudeModelId, isOpenAiChatModelId, modelDisplayName, modelForProvider, sortModelIds } from '../../src/services/aiModels';
import { AI_KEYS, AI_PROVIDERS, aiConfigured, type AiConfig } from '../env';
import { AiError, ANTHROPIC_API_URL, anthropicKeyHeaders, NOT_CONNECTED, NOT_CONNECTED_IN_DEMO, type AiClient } from './client';
import { OPENAI_API_URL, openAiHeaders } from './openaiClient';

/** A service's model list changes rarely; asking once per ten minutes is plenty (and it costs nothing). */
const LIST_TTL_MS = 10 * 60_000;

/** What a client needs: which service, its credential, and the model. */
export interface AiClientConfig {
  provider: AiProviderName;
  apiKey?: string;
  bearerToken?: string;
  region: string;
  model: string;
}

/** What the user chose in Settings for the AI: a model (else .env's), and their own versions of the prompts. */
export interface AiChoices {
  model?: string;
  prompts: AiPromptTexts;
}

export interface AiProviderDeps {
  /**
   * .env's AI settings, re-read each time so a key saved in Settings works
   * without a restart. `pending`: lines about to be written, applied on top
   * (what the configuration would be — so a key is checked before it is saved).
   */
  loadConfig: (pending?: Record<string, string>) => AiConfig;
  /** Settings' choices, read together: one query per job. */
  chosen: () => Promise<AiChoices>;
  createClient: (config: AiClientConfig) => AiClient;
  /** Writes AI settings to .env (Settings › AI connection). Absent where they can't be changed (the demo). */
  saveConfig?: (values: Record<string, string>) => void;
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  now?: () => number;
}

export type AiProvider = ReturnType<typeof createAiProvider>;
type AiDescription = Pick<AiStatus, 'provider' | 'serviceName' | 'configured' | 'savedKeys' | 'model' | 'modelName' | 'region'>;
/** A model listing, or why there is none — `refused` when the service turned the key down (not just unreachable). */
type Listing = string[] | { problem: string; refused: boolean };

const SERVICE_NAMES: Record<AiProviderName, string> = { anthropic: 'the Anthropic API', openai: 'OpenAI', bedrock: 'Amazon Bedrock' };
const KEY_NAMES: Record<AiProviderName, string> = { anthropic: 'an Anthropic API key', openai: 'an OpenAI API key', bedrock: 'a Bedrock API key' };
const capitalized = (text: string) => `${text[0]!.toUpperCase()}${text.slice(1)}`;

/**
 * Which AI service and model the app talks to, and a client for it. The model
 * is decided per use: the one picked in Settings (as that service names it),
 * else .env's, else the service's default. Everything that calls the model
 * (reports, categorizing, receipts, chat) goes through here, so a change
 * applies to the next call.
 */
export function createAiProvider({ loadConfig, chosen, createClient, saveConfig, fetchImpl = fetch, now = Date.now }: AiProviderDeps) {
  let listed: { at: number; key: string; ids: string[] } | null = null;
  /**
   * The connection (service, region, key) the service turned down on the last
   * real model call, for the on-screen notice (server/attention.ts). Kept in
   * memory only; cleared by the next call that works, by Settings saving or
   * removing a connection — and it stops applying once the key in .env changes.
   */
  let refusedConnection: string | null = null;
  /** The SDKs hand their fetch a URL or Request as well as a string. */
  const sdkFetch = (input: string | URL | Request, init?: RequestInit) => fetchImpl(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url, init);
  const credential = (config: AiConfig) => config.keys[config.provider];
  const cacheKey = (config: AiConfig) => `${config.provider}|${config.region}|${credential(config)}`;
  // A model chosen on another service (Claude, then a switch to OpenAI) doesn't apply here.
  const effectiveModel = (config: AiConfig, choice: string | undefined) => (choice && modelForProvider(choice, config.provider)) || config.model;

  /** The model ids the service offers this account (free listing calls; no tokens spent). */
  async function fetchModelIds(config: AiConfig): Promise<Listing> {
    const key = credential(config)!;
    const service = SERVICE_NAMES[config.provider];
    try {
      if (config.provider === 'bedrock') {
        const response = await fetchImpl(`https://bedrock-mantle.${config.region}.api.aws/v1/models`, {
          headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(15_000),
        });
        if (response.status === 401 || response.status === 403) {
          return { problem: 'Amazon Bedrock refused the API key — short-term keys expire. Paste a new one in Settings › AI.', refused: true };
        }
        if (!response.ok) return { problem: 'Amazon Bedrock’s model list is unavailable right now. Try again in a few minutes.', refused: false };
        const body = (await response.json()) as { data?: { id?: unknown }[] };
        return (body.data ?? []).map((model) => model.id).filter((id): id is string => typeof id === 'string' && isClaudeModelId(id));
      }
      const ids: string[] = [];
      const options = { fetch: sdkFetch, maxRetries: 0, timeout: 15_000 };
      if (config.provider === 'anthropic') {
        const sdk = new Anthropic({ apiKey: key, authToken: null, baseURL: ANTHROPIC_API_URL, defaultHeaders: anthropicKeyHeaders(key), ...options });
        for await (const model of sdk.models.list()) if (isClaudeModelId(model.id)) ids.push(model.id);
      } else {
        const sdk = new OpenAI({ apiKey: key, baseURL: OPENAI_API_URL, organization: null, project: null, defaultHeaders: openAiHeaders(key), ...options });
        for await (const model of sdk.models.list()) if (isOpenAiChatModelId(model.id)) ids.push(model.id);
      }
      return ids;
    } catch (error) {
      // Never echo the error: it can carry the request, and with it the key.
      const refused =
        error instanceof Anthropic.AuthenticationError ||
        error instanceof Anthropic.PermissionDeniedError ||
        error instanceof OpenAI.AuthenticationError ||
        error instanceof OpenAI.PermissionDeniedError;
      return refused
        ? { problem: `${capitalized(service)} didn't accept the API key. Check it in Settings › AI.`, refused: true }
        : { problem: `Couldn't reach ${service} to list its models.`, refused: false };
    }
  }

  async function describe(choice?: AiChoices): Promise<AiDescription> {
    const config = loadConfig();
    const model = effectiveModel(config, (choice ?? (await chosen())).model);
    return {
      provider: config.provider,
      serviceName: SERVICE_NAMES[config.provider],
      configured: aiConfigured(config),
      savedKeys: AI_PROVIDERS.filter((service) => config.keys[service]),
      model,
      modelName: modelDisplayName(model),
      region: config.region,
    };
  }

  /**
   * What a job needs, with Settings read once: a client for the model in
   * effect (null without a key), and the user's versions of the prompts.
   */
  async function job(): Promise<{ client: AiClient | null; prompts: AiPromptTexts }> {
    const config = loadConfig();
    const choice = await chosen();
    if (!aiConfigured(config)) return { client: null, prompts: choice.prompts };
    const key = credential(config)!;
    const client = createClient({
      provider: config.provider,
      ...(config.provider === 'bedrock' ? { bearerToken: key } : { apiKey: key }),
      region: config.region,
      model: effectiveModel(config, choice.model),
    });
    return { client: watched(client, cacheKey(config)), prompts: choice.prompts };
  }

  /** The same client, noting whether the service accepted the key (every model call passes through here). */
  function watched(client: AiClient, connection: string): AiClient {
    const watch = <T>(call: Promise<T>): Promise<T> =>
      call.then(
        (result) => {
          refusedConnection = null;
          return result;
        },
        (error: unknown) => {
          if (error instanceof AiError && error.code === 'auth') refusedConnection = connection;
          throw error;
        },
      );
    return {
      model: client.model,
      callTool: (request) => watch(client.callTool(request)),
      ...(client.converse && { converse: (request) => watch(client.converse!(request)) }),
    };
  }

  return {
    /**
     * The service in use turned its key down on the last model call, and that
     * key is still the one saved: its name ("Amazon Bedrock"), else null. No
     * request is made to find out.
     */
    keyRefused(): string | null {
      if (refusedConnection === null) return null;
      const config = loadConfig();
      return aiConfigured(config) && cacheKey(config) === refusedConnection ? SERVICE_NAMES[config.provider] : null;
    },

    /** Forgets a refused key (a new connection was saved; the test backend between tests). */
    clearKeyRefused(): void {
      refusedConnection = null;
    },

    /** The service has a key (no I/O; nothing is checked against it). */
    configured(): boolean {
      return aiConfigured(loadConfig());
    },

    job,

    /** A client for the model in effect; null without a key. */
    async client(): Promise<AiClient | null> {
      return (await job()).client;
    },

    describe,

    /** Why an AI feature can't run yet, said so it can be acted on here (the demo can't connect a service). */
    notConnected: saveConfig ? NOT_CONNECTED : NOT_CONNECTED_IN_DEMO,

    /**
     * The models this account can use on its service. When the list can't be
     * had, the model in effect is still offered, with the reason.
     */
    async listModels(): Promise<AiModelList> {
      const config = loadConfig();
      const current = effectiveModel(config, (await chosen()).model);
      const withNames = (ids: string[]) => sortModelIds([...new Set([...ids, current])]).map((id) => ({ id, name: modelDisplayName(id) }));
      const answer = (ids: string[], problem?: string): AiModelList => ({ models: withNames(ids), current, defaultModel: config.model, ...(problem && { problem }) });
      if (!aiConfigured(config)) return answer([], 'Connect an AI service in Settings › AI to see its models.');

      const key = cacheKey(config);
      if (listed && listed.key === key && now() - listed.at < LIST_TTL_MS) return answer(listed.ids);
      const ids = await fetchModelIds(config);
      if (!Array.isArray(ids)) return answer([], ids.problem);
      listed = { at: now(), key, ids };
      return answer(ids);
    },

    /** Whether Settings can change the connection here (not in the demo). */
    editable: Boolean(saveConfig),

    /**
     * Uses `provider` from now on, with a new key when one is given (else the
     * one already saved for it), and Bedrock's region. The key is checked
     * first, with a free model listing: one the service refuses is not saved,
     * so a typo never replaces a key that works; one that can't be checked
     * (the service unreachable) is saved, and that is said. A service with no
     * key at all is not switched to.
     */
    async saveConnection(input: { provider: AiProviderName; apiKey?: string; region?: string; use?: boolean }): Promise<{ status: AiDescription; saved: boolean; problem?: string }> {
      if (!saveConfig) throw new Error('The AI connection cannot be changed here.');
      const key = {
        ...(input.apiKey && { [AI_KEYS[input.provider]]: input.apiKey }),
        ...(input.provider === 'bedrock' && input.region && { [AI_KEYS.region]: input.region }),
      };
      // `use: false` keeps the service in use — named outright, because a key saved with no
      // AI_PROVIDER line would otherwise switch services by itself (the first one with a key).
      // With nothing working yet, the new key's service is the one to use.
      const before = loadConfig();
      const keep = input.use === false && aiConfigured(before) && before.provider !== input.provider;
      const values: Record<string, string> = { [AI_KEYS.provider]: keep ? before.provider : input.provider, ...key };
      // The key is checked against its own service, whichever one stays in use.
      const candidate = loadConfig({ ...values, [AI_KEYS.provider]: input.provider });
      if (!aiConfigured(candidate)) {
        return { status: await describe(), saved: false, problem: `Paste ${KEY_NAMES[input.provider]} first: none is saved for ${SERVICE_NAMES[input.provider]}.` };
      }
      const checked = await fetchModelIds(candidate);
      if (!Array.isArray(checked) && checked.refused) return { status: await describe(), saved: false, problem: checked.problem };

      saveConfig(values);
      refusedConnection = null;
      // The check's listing is the model picker's too (when the checked service is the one in use).
      listed = Array.isArray(checked) && !keep ? { at: now(), key: cacheKey(candidate), ids: checked } : null;
      const status = await describe();
      return Array.isArray(checked) ? { status, saved: true } : { status, saved: true, problem: `Saved. ${checked.problem} The key will be tried on the next AI request.` };
    },

    /** Forgets `provider`'s key (and stops naming it as the service in use). */
    async removeConnection(provider: AiProviderName): Promise<AiDescription> {
      if (!saveConfig) throw new Error('The AI connection cannot be changed here.');
      const before = loadConfig();
      saveConfig({ [AI_KEYS[provider]]: '', ...(before.provider === provider && { [AI_KEYS.provider]: '' }) });
      listed = null;
      refusedConnection = null;
      return describe();
    },
  };
}
