import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  decodeSetupToken,
  fetchAccountSet,
  parseAccessUrl,
  resolveAccessUrl,
  SimplefinError,
} from '../../server/simplefin';

const CLAIM_URL = 'https://bridge.example/simplefin/claim/abc123';
const SETUP_TOKEN = Buffer.from(CLAIM_URL).toString('base64');
const ACCESS_URL = 'https://user%40x:p%24ss@bridge.example/simplefin';

let envPath: string;
beforeEach(() => {
  envPath = join(mkdtempSync(join(tmpdir(), 'sfin-')), '.env');
});

const textResponse = (body: string, status = 200) => new Response(body, { status });


describe('protocol helpers', () => {
  test('setup token decodes to its https claim URL', () => {
    expect(decodeSetupToken(`  ${SETUP_TOKEN}\n`)).toBe(CLAIM_URL);
  });

  test('non-https or garbage tokens are rejected before any request', () => {
    expect(() => decodeSetupToken(Buffer.from('http://evil.example/claim').toString('base64'))).toThrow(SimplefinError);
    expect(() => decodeSetupToken('not-a-token')).toThrow(SimplefinError);
  });

  test('access URL splits into a credential-free base URL and a Basic header', () => {
    const { baseUrl, authorization } = parseAccessUrl(ACCESS_URL);
    expect(baseUrl).toBe('https://bridge.example/simplefin');
    expect(Buffer.from(authorization.replace('Basic ', ''), 'base64').toString()).toBe('user@x:p$ss');
  });
});

describe('resolveAccessUrl', () => {
  test('claims the setup token once, saves the access URL, clears the spent token', async () => {
    writeFileSync(envPath, `# secrets\nSIMPLEFIN_SETUP_TOKEN=${SETUP_TOKEN}\nSIMPLEFIN_ACCESS_URL=\n`);
    const fetchImpl = vi.fn(async () => textResponse(`${ACCESS_URL}\n`));

    // Concurrent callers must share a single claim — the token is single-use.
    const [a, b] = await Promise.all([resolveAccessUrl(envPath, fetchImpl), resolveAccessUrl(envPath, fetchImpl)]);
    expect(a).toBe(ACCESS_URL);
    expect(b).toBe(ACCESS_URL);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(CLAIM_URL, { method: 'POST' });
    expect(readFileSync(envPath, 'utf8')).toBe(`# secrets\nSIMPLEFIN_SETUP_TOKEN=\nSIMPLEFIN_ACCESS_URL=${ACCESS_URL}\n`);

    // Later calls use the saved URL without touching the network.
    expect(await resolveAccessUrl(envPath, fetchImpl)).toBe(ACCESS_URL);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test('explains what to do when nothing is configured', async () => {
    await expect(resolveAccessUrl(envPath, vi.fn())).rejects.toMatchObject({ code: 'not-configured', status: 400 });
  });

  test('a rejected (already-claimed) token reports token-spent and leaves .env alone', async () => {
    const original = `SIMPLEFIN_SETUP_TOKEN=${SETUP_TOKEN}\n`;
    writeFileSync(envPath, original);
    await expect(resolveAccessUrl(envPath, async () => textResponse('', 403))).rejects.toMatchObject({ code: 'token-spent' });
    expect(readFileSync(envPath, 'utf8')).toBe(original);
  });

  test('never burns the token when .env cannot be written', async () => {
    writeFileSync(envPath, `SIMPLEFIN_SETUP_TOKEN=${SETUP_TOKEN}\n`);
    chmodSync(envPath, 0o400);
    const fetchImpl = vi.fn();
    await expect(resolveAccessUrl(envPath, fetchImpl)).rejects.toMatchObject({ code: 'env-not-writable' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('fetchAccountSet', () => {
  beforeEach(() => writeFileSync(envPath, `SIMPLEFIN_ACCESS_URL=${ACCESS_URL}\n`));

  test('sends basic auth + version=2, forwards only whitelisted numeric params', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ accounts: [] }));
    const query = new URLSearchParams({ 'start-date': '1750000000', 'end-date': 'DROP', account: 'x', pending: '1' });
    expect(await fetchAccountSet(envPath, query, fetchImpl)).toEqual({ accounts: [] });

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://bridge.example/simplefin/accounts?version=2&start-date=1750000000');
    expect(url).not.toContain('p%24ss');
    expect((init.headers as Record<string, string>).Authorization).toMatch(/^Basic /);
  });

  test.each([
    [403, 'access-revoked'],
    [402, 'payment-required'],
    [500, 'upstream-error'],
  ])('HTTP %i maps to %s without leaking credentials', async (status, code) => {
    const error = await fetchAccountSet(envPath, new URLSearchParams(), async () => textResponse('', status)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SimplefinError);
    expect(error).toMatchObject({ code });
    expect((error as Error).message).not.toContain('p$ss');
    expect((error as Error).message).not.toContain('bridge.example');
  });
});
