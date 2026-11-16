import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DEFAULT_RECEIPTS_DIR } from './receipts/receiptFolder';
import type { AiProviderName } from '../src/types';
import { AWS_REGION_PATTERN } from '../src/services/aiModels';
import { parseEnv } from './envFile';

/** Server configuration from the gitignored root `.env` (process env wins). */
export interface ServerConfig {
  envPath: string;
  apiPort: number;
  /**
   * A Postgres server, when one is configured (DATABASE_URL, or the Docker
   * setup's BUDGET_DB_PASSWORD). Otherwise the built-in database in `dataDir`.
   */
  databaseUrl?: string;
  /** The built-in database's folder (BUDGET_DATA_DIR; by default `data/` beside .env). */
  dataDir: string;
  /** Hours between scheduled bank syncs; 0 disables the job. */
  autoSyncHours: number;
  /** The web app's address (links in emails, the return after connecting Gmail), when set; else the server's own. */
  appUrl?: string;
  /** Where receipt pictures arrive (iCloud Drive/Receipts unless RECEIPTS_DIR says otherwise). */
  receiptsDir: string;
}

/**
 * Which AI service the app uses and how it gets in, re-read from .env on
 * demand so a key saved in Settings works without a restart:
 *
 *  - `anthropic`: the Anthropic API, with ANTHROPIC_API_KEY;
 *  - `openai`: the OpenAI API, with OPENAI_API_KEY;
 *  - `bedrock`: Claude on Amazon Bedrock, with AWS_BEARER_TOKEN_BEDROCK.
 *
 * AI_PROVIDER says which, when set; otherwise the first service that has a
 * key, in that order. Every key, the service and the models are read from
 * .env ONLY — Settings writes them there — so a key someone happens to have
 * exported in their shell can't quietly become the one this app spends, and
 * "Remove key" (an empty line) really removes it. Only the AWS region falls
 * back to the shell's AWS_REGION / AWS_DEFAULT_REGION when .env names none,
 * and a region is only ever used when it looks like one: Bedrock's address is
 * built from it.
 */
export const AI_PROVIDERS: readonly AiProviderName[] = ['anthropic', 'openai', 'bedrock'];

/** The .env keys behind each service. */
export const AI_KEYS = { provider: 'AI_PROVIDER', anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', bedrock: 'AWS_BEARER_TOKEN_BEDROCK', region: 'AWS_REGION' } as const;

/** Each service's model when neither Settings nor .env names one. */
export const DEFAULT_MODELS: Record<AiProviderName, string> = {
  anthropic: 'claude-opus-5-5',
  openai: 'gpt-5',
  bedrock: 'anthropic.claude-opus-5',
};

const MODEL_KEYS: Record<AiProviderName, string> = { anthropic: 'ANTHROPIC_MODEL', openai: 'OPENAI_MODEL', bedrock: 'BEDROCK_MODEL_ID' };

export interface AiConfig {
  provider: AiProviderName;
  /** Every key saved in .env, by service (Settings can switch to any of them without a new one). */
  keys: Partial<Record<AiProviderName, string>>;
  region: string;
  /** The model when Settings names none. */
  model: string;
}

/**
 * `pending`: .env lines about to be written, applied on top — what the
 * configuration WOULD be, so a new key can be checked before it replaces one
 * that works.
 */
export function loadAiConfig(envPath: string, env: NodeJS.ProcessEnv = process.env, pending: Record<string, string> = {}): AiConfig {
  const file = { ...(existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {}), ...pending };
  const fromFile = (key: string): string | undefined => file[key] || undefined;
  const keys: AiConfig['keys'] = Object.fromEntries(AI_PROVIDERS.flatMap((service) => (fromFile(AI_KEYS[service]) ? [[service, fromFile(AI_KEYS[service])!]] : [])));
  const named = fromFile(AI_KEYS.provider) as AiProviderName | undefined;
  const provider: AiProviderName = named && AI_PROVIDERS.includes(named) ? named : keys.anthropic ? 'anthropic' : keys.openai ? 'openai' : 'bedrock';
  const region = fromFile(AI_KEYS.region) ?? (env.AWS_REGION || env.AWS_DEFAULT_REGION);
  return {
    provider,
    keys,
    region: region && AWS_REGION_PATTERN.test(region) ? region : 'us-east-1',
    model: fromFile(MODEL_KEYS[provider]) ?? DEFAULT_MODELS[provider],
  };
}

/** Whether the service in `config` has what it needs to be called. */
export const aiConfigured = (config: AiConfig): boolean => Boolean(config.keys[config.provider]);

export function loadConfig(envPath: string): ServerConfig {
  const file = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
  const get = (key: string): string | undefined => process.env[key] || file[key] || undefined;

  const password = get('BUDGET_DB_PASSWORD');
  const databaseUrl =
    get('DATABASE_URL') ??
    (password
      ? `postgres://budget_calendar:${encodeURIComponent(password)}@127.0.0.1:${get('BUDGET_DB_PORT') ?? '5439'}/budget_calendar`
      : undefined);

  const autoSyncHours = Number(get('SIMPLEFIN_AUTO_SYNC_HOURS') ?? '12');
  const appUrl = get('APP_URL') ?? (get('PORT') ? `http://localhost:${get('PORT')}` : undefined);
  return {
    envPath,
    apiPort: Number(get('API_PORT') ?? '5180'),
    ...(databaseUrl && { databaseUrl }),
    dataDir: resolve(dirname(envPath), get('BUDGET_DATA_DIR') ?? 'data'),
    autoSyncHours: Number.isFinite(autoSyncHours) && autoSyncHours >= 0 ? autoSyncHours : 12,
    // No trailing slash: links are built as `${appUrl}/…`, and "//?…" would be a different origin.
    // Unset: the server's own address (one program), or Vite's port in development (PORT, from init.sh).
    ...(appUrl && { appUrl: appUrl.replace(/\/+$/, '') }),
    receiptsDir: get('RECEIPTS_DIR') ?? DEFAULT_RECEIPTS_DIR,
  };
}
