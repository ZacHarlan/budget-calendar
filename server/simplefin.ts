import { accessSync, constants } from 'node:fs';
import { parseEnv, readEnvFile, updateEnvFile, upsertEnvValue, writeEnvFile } from './envFile';

/**
 * SimpleFIN protocol client (https://www.simplefin.org/protocol.html) for
 * bank sync. Runs ONLY in the server, so the credentials in `.env` never
 * reach browser code:
 *
 *   setup token (base64 claim URL) ──POST once──▶ access URL (basic-auth)
 *   access URL + /accounts ──GET──▶ account set JSON
 *
 * Settings › Bank claims a pasted token straight away (`connectSimplefin`):
 * only the access URL is ever stored, and a token that doesn't work leaves
 * nothing behind. A token put in .env by hand is still claimed on first use.
 */

export const SETUP_TOKEN_KEY = 'SIMPLEFIN_SETUP_TOKEN';
export const ACCESS_URL_KEY = 'SIMPLEFIN_ACCESS_URL';

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** An error safe to show the user: never contains credentials. */
export class SimplefinError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// Protocol
// ---------------------------------------------------------------------------

/** A secure address, or `problem` (the user's words) as the error. */
function requireHttps(raw: string, problem: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SimplefinError(400, 'bad-config', problem);
  }
  if (url.protocol !== 'https:') throw new SimplefinError(400, 'bad-config', problem);
  return url;
}

const DAMAGED = 'The saved bank connection is damaged. Disconnect in Settings › Bank, then connect again with a new setup token from SimpleFIN Bridge.';

/** A setup token is a base64-encoded claim URL. */
export function decodeSetupToken(token: string): string {
  const decoded = Buffer.from(token.trim(), 'base64').toString('utf8').trim();
  return requireHttps(decoded, "That isn't a SimpleFIN setup token. Copy the whole token from SimpleFIN Bridge and paste it again.").toString();
}

/** Splits `https://user:pass@host/path` into a credential-free URL + header. */
export function parseAccessUrl(accessUrl: string): { baseUrl: string; authorization: string } {
  const url = requireHttps(accessUrl.trim(), DAMAGED);
  if (!url.username) throw new SimplefinError(400, 'bad-config', DAMAGED);
  const credentials = `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`;
  url.username = '';
  url.password = '';
  return {
    baseUrl: url.toString().replace(/\/$/, ''),
    authorization: `Basic ${Buffer.from(credentials, 'utf8').toString('base64')}`,
  };
}

async function claimAccessUrl(setupToken: string, fetchImpl: FetchLike): Promise<string> {
  const claimUrl = decodeSetupToken(setupToken);
  const response = await fetchImpl(claimUrl, { method: 'POST' });
  if (response.status === 403) {
    throw new SimplefinError(
      403,
      'token-spent',
      'SimpleFIN rejected the setup token — it is invalid or was already used (each token works once). Create a new one in SimpleFIN Bridge and paste it in Settings › Bank.',
    );
  }
  if (!response.ok) {
    console.warn(`[simplefin] claim refused: HTTP ${response.status}`);
    throw new SimplefinError(502, 'claim-failed', 'SimpleFIN couldn’t finish connecting just now. Try again in a few minutes.');
  }
  const accessUrl = (await response.text()).trim();
  parseAccessUrl(accessUrl); // validate before persisting
  return accessUrl;
}

let claimInFlight: Promise<string> | null = null;

/**
 * Returns the access URL from `.env`, claiming the setup token first when
 * only a token is present. Concurrent callers share one claim (the token is
 * single-use, so a second POST would fail).
 */
export async function resolveAccessUrl(envPath: string, fetchImpl: FetchLike = fetch): Promise<string> {
  const env = parseEnv(readEnvFile(envPath));
  if (env[ACCESS_URL_KEY]) return env[ACCESS_URL_KEY];
  if (claimInFlight) return claimInFlight;

  const setupToken = env[SETUP_TOKEN_KEY];
  if (!setupToken) {
    throw new SimplefinError(
      400,
      'not-configured',
      'Your bank is not connected yet. Connect it in Settings › Bank (with a setup token from SimpleFIN Bridge), then try again.',
    );
  }
  // The claim burns the token, so make sure the result can be saved first.
  try {
    accessSync(envPath, constants.W_OK);
  } catch {
    throw new SimplefinError(500, 'env-not-writable', 'The connection could not be saved: the app can’t write its settings file. Restart Budget Calendar and try again.');
  }

  claimInFlight = (async () => {
    const accessUrl = await claimAccessUrl(setupToken, fetchImpl);
    let content = readEnvFile(envPath);
    content = upsertEnvValue(content, ACCESS_URL_KEY, accessUrl);
    content = upsertEnvValue(content, SETUP_TOKEN_KEY, '');
    writeEnvFile(envPath, content);
    return accessUrl;
  })();
  try {
    return await claimInFlight;
  } finally {
    claimInFlight = null;
  }
}

/**
 * Settings › Bank › Connect: claims `setupToken` now (the person's explicit
 * action; one request) and stores only the access URL it returns. A token
 * that isn't one, or that SimpleFIN refuses, saves nothing.
 */
export async function connectSimplefin(envPath: string, setupToken: string, fetchImpl: FetchLike = fetch): Promise<void> {
  try {
    decodeSetupToken(setupToken);
  } catch {
    throw new SimplefinError(400, 'bad-token', "That isn't a SimpleFIN setup token. Copy the whole token from SimpleFIN Bridge and paste it again.");
  }
  try {
    accessSync(envPath, constants.W_OK);
  } catch {
    throw new SimplefinError(500, 'env-not-writable', 'The connection could not be saved: the app can’t write its settings file. Restart Budget Calendar and try again.');
  }
  if (claimInFlight) await claimInFlight.catch(() => undefined);
  claimInFlight = (async () => {
    const accessUrl = await claimAccessUrl(setupToken, fetchImpl);
    updateEnvFile(envPath, { [ACCESS_URL_KEY]: accessUrl, [SETUP_TOKEN_KEY]: '' });
    return accessUrl;
  })();
  try {
    await claimInFlight;
  } finally {
    claimInFlight = null;
  }
}

/** Settings › Bank › Disconnect: forgets the connection here (revoking it at SimpleFIN is the person's step). */
export function disconnectSimplefin(envPath: string): void {
  updateEnvFile(envPath, { [ACCESS_URL_KEY]: '', [SETUP_TOKEN_KEY]: '' });
}

/** Query parameters the browser may forward to SimpleFIN's GET /accounts. */
const FORWARDED_PARAMS = ['start-date', 'end-date'] as const;

/** Fetches the account set; returns SimpleFIN's JSON untouched. */
export async function fetchAccountSet(
  envPath: string,
  query: URLSearchParams,
  fetchImpl: FetchLike = fetch,
): Promise<unknown> {
  const accessUrl = await resolveAccessUrl(envPath, fetchImpl);
  const { baseUrl, authorization } = parseAccessUrl(accessUrl);

  // version=2: structured `errlist` + `connections` (per the Bridge dev guide).
  const params = new URLSearchParams({ version: '2' });
  for (const name of FORWARDED_PARAMS) {
    const value = query.get(name);
    if (value !== null && /^\d{1,12}$/.test(value)) params.set(name, value);
  }

  const response = await fetchImpl(`${baseUrl}/accounts?${params.toString()}`, {
    headers: { Authorization: authorization },
  });
  if (response.status === 403) {
    throw new SimplefinError(
      403,
      'access-revoked',
      'SimpleFIN denied access — the connection was revoked or has expired. Disconnect in Settings › Bank, then connect again with a new setup token.',
    );
  }
  if (response.status === 402) {
    throw new SimplefinError(402, 'payment-required', 'Your SimpleFIN Bridge subscription needs renewing. Renew it at SimpleFIN Bridge, then click Sync bank again.');
  }
  if (!response.ok) {
    console.warn(`[simplefin] accounts request refused: HTTP ${response.status}`);
    throw new SimplefinError(502, 'upstream-error', 'SimpleFIN had a problem answering just now. Try again in a few minutes.');
  }
  return response.json();
}
