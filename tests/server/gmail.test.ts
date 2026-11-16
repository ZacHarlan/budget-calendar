import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { buildMime, createGmail, GmailError } from '../../server/alerts/gmail';

const REDIRECT = 'http://127.0.0.1:5180/api/alerts/gmail/callback';
const REFRESH = 'rt-secret-refresh-token';
const idToken = (claims: object) => `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;

let envPath: string;
beforeEach(() => {
  envPath = join(mkdtempSync(join(tmpdir(), 'gmail-')), '.env');
  writeFileSync(envPath, 'GOOGLE_CLIENT_ID=client-123\nGOOGLE_CLIENT_SECRET=secret-456\n');
});

/** A scripted Google: answers by URL and records every request. */
function google(overrides: Partial<Record<'token' | 'send' | 'revoke', (init?: RequestInit) => Response>> = {}) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      return overrides.token?.(init) ??
        Response.json({ access_token: 'at-1', expires_in: 3600, refresh_token: REFRESH, scope: 'openid email https://www.googleapis.com/auth/gmail.send', id_token: idToken({ email: 'pat@example.com', email_verified: true }) });
    }
    if (url.startsWith('https://gmail.googleapis.com/')) return overrides.send?.(init) ?? Response.json({ id: 'msg-1' });
    if (url.startsWith('https://oauth2.googleapis.com/revoke')) return overrides.revoke?.(init) ?? new Response('', { status: 200 });
    throw new Error(`unexpected ${url}`);
  });
  return { fetchImpl, calls };
}

const connect = async (gmail: ReturnType<typeof createGmail>) => {
  const state = new URL(gmail.startAuth()).searchParams.get('state')!;
  return gmail.completeAuth('auth-code', state);
};

describe('Gmail — connecting', () => {
  test('status reflects configuration and connection, never a token', async () => {
    const { fetchImpl } = google();
    const gmail = createGmail({ envPath, redirectUri: REDIRECT, fetchImpl });
    expect(gmail.status()).toEqual({ configured: true, connected: false });
    await connect(gmail);
    expect(gmail.status()).toEqual({ configured: true, connected: true, address: 'pat@example.com', via: 'google-sign-in' });
    expect(JSON.stringify(gmail.status())).not.toContain(REFRESH);
  });

  test('the consent URL asks for send-only access, with PKCE (S256) and a state', () => {
    const url = new URL(createGmail({ envPath, redirectUri: REDIRECT, fetchImpl: google().fetchImpl }).startAuth());
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: 'client-123', redirect_uri: REDIRECT, response_type: 'code', code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent',
    });
    expect(url.searchParams.get('scope')).toBe('openid email https://www.googleapis.com/auth/gmail.send');
    expect(url.searchParams.get('scope')).not.toMatch(/readonly|modify|mail\.google\.com/);
    expect(url.searchParams.get('state')!.length).toBeGreaterThan(20);
  });

  test('the code exchange carries the verifier that matches the challenge, and the token is saved owner-only', async () => {
    const { fetchImpl, calls } = google();
    const gmail = createGmail({ envPath, redirectUri: REDIRECT, fetchImpl });
    const url = new URL(gmail.startAuth());
    expect(await gmail.completeAuth('auth-code', url.searchParams.get('state')!)).toBe('pat@example.com');

    const body = new URLSearchParams(calls[0]!.init!.body as string);
    const challenge = createHash('sha256').update(body.get('code_verifier')!).digest('base64url');
    expect(challenge).toBe(url.searchParams.get('code_challenge'));
    expect(Object.fromEntries(body)).toMatchObject({ grant_type: 'authorization_code', code: 'auth-code', client_id: 'client-123', client_secret: 'secret-456', redirect_uri: REDIRECT });

    const env = readFileSync(envPath, 'utf8');
    expect(env).toContain(`GMAIL_REFRESH_TOKEN=${REFRESH}`);
    expect(env).toContain('GMAIL_ADDRESS=pat@example.com');
    expect(env).toContain('GOOGLE_CLIENT_ID=client-123'); // the rest of .env is kept
    // Windows has no owner-only mode: the per-user folder keeps it private there.
    if (process.platform !== 'win32') expect(statSync(envPath).mode & 0o777).toBe(0o600);
  });

  test('a state that was never issued, or is used twice, or went stale, is refused', async () => {
    const { fetchImpl } = google();
    let clock = 1_000_000;
    const gmail = createGmail({ envPath, redirectUri: REDIRECT, fetchImpl, now: () => clock });
    await expect(gmail.completeAuth('c', 'forged-state')).rejects.toMatchObject({ code: 'bad-state' });

    const state = new URL(gmail.startAuth()).searchParams.get('state')!;
    await gmail.completeAuth('c', state);
    await expect(gmail.completeAuth('c', state)).rejects.toMatchObject({ code: 'bad-state' }); // one-time

    const late = new URL(gmail.startAuth()).searchParams.get('state')!;
    clock += 11 * 60_000;
    await expect(gmail.completeAuth('c', late)).rejects.toMatchObject({ code: 'bad-state' });
  });

  test('refuses a grant without a refresh token, an address, or the send permission', async () => {
    for (const [answer, code] of [
      [{ access_token: 'a', id_token: idToken({ email: 'z@example.com' }) }, 'no-refresh-token'],
      [{ access_token: 'a', refresh_token: 'r' }, 'no-address'],
      [{ access_token: 'a', refresh_token: 'r', id_token: idToken({ email: 'z@example.com' }), scope: 'openid email' }, 'no-send-scope'],
    ] as const) {
      const gmail = createGmail({ envPath, redirectUri: REDIRECT, fetchImpl: google({ token: () => Response.json(answer) }).fetchImpl });
      await expect(connect(gmail)).rejects.toMatchObject({ code });
    }
  });

  test('without a Google sign-in set up it says so in plain words, and points to the app password', () => {
    writeFileSync(envPath, '');
    const gmail = createGmail({ envPath, redirectUri: REDIRECT, fetchImpl: google().fetchImpl });
    expect(gmail.status()).toEqual({ configured: false, connected: false });
    expect(() => gmail.startAuth()).toThrow(/Signing in with Google isn’t set up in this copy of the app\. Use a Gmail app password instead/);
  });
});

describe('Gmail — sending', () => {
  const message = { to: ['pat@example.com'], subject: '⚠ Balance may drop — soon', text: 'plain', html: '<p>html</p>' };

  test('refreshes an access token once, then reuses it until it expires', async () => {
    const { fetchImpl, calls } = google();
    let clock = 1_000_000;
    const gmail = createGmail({ envPath, redirectUri: REDIRECT, fetchImpl, now: () => clock });
    await connect(gmail);
    calls.length = 0;

    await gmail.send(message);
    await gmail.send(message);
    expect(calls.filter((c) => c.url.includes('/token'))).toHaveLength(0); // the connect-time token is still fresh
    clock += 3_600_000;
    await gmail.send(message);
    const refreshes = calls.filter((c) => c.url.includes('/token'));
    expect(refreshes).toHaveLength(1);
    expect(new URLSearchParams(refreshes[0]!.init!.body as string).get('grant_type')).toBe('refresh_token');
  });

  test('the message is proper MIME: encoded subject, both parts, from the connected address', async () => {
    const { fetchImpl, calls } = google();
    const gmail = createGmail({ envPath, redirectUri: REDIRECT, fetchImpl });
    await connect(gmail);
    await gmail.send(message);
    const send = calls.find((c) => c.url.includes('/messages/send'))!;
    expect((send.init!.headers as Record<string, string>).Authorization).toBe('Bearer at-1');
    const raw = Buffer.from(JSON.parse(send.init!.body as string).raw, 'base64url').toString('utf8');
    expect(raw).toMatch(/^From: pat@example\.com\r\nTo: pat@example\.com\r\nSubject: =\?UTF-8\?B\?/);
    expect(raw).toContain('Content-Type: text/plain; charset=UTF-8');
    expect(raw).toContain('Content-Type: text/html; charset=UTF-8');
  });

  test('an expired or revoked grant says to reconnect (the technical reason goes to the log)', async () => {
    const gmail = createGmail({ envPath, redirectUri: REDIRECT, fetchImpl: google({ token: () => Response.json({ error: 'invalid_grant' }, { status: 400 }) }).fetchImpl });
    writeFileSync(envPath, `GOOGLE_CLIENT_ID=client-123\nGMAIL_REFRESH_TOKEN=${REFRESH}\nGMAIL_ADDRESS=pat@example.com\n`);
    const error = await gmail.send(message).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GmailError);
    expect(error).toMatchObject({ code: 'revoked' });
    expect((error as Error).message).toMatch(/Reconnect Gmail in Settings › Email alerts/);
    expect((error as Error).message).not.toContain(REFRESH);
  });

  test('a 401 from Gmail drops the cached token so the next send refreshes', async () => {
    let first = true;
    const { fetchImpl, calls } = google({ send: () => (first ? ((first = false), new Response('', { status: 401 })) : Response.json({ id: 'm' })) });
    const gmail = createGmail({ envPath, redirectUri: REDIRECT, fetchImpl });
    await connect(gmail);
    calls.length = 0;
    await expect(gmail.send(message)).rejects.toMatchObject({ code: 'unauthorized' });
    await gmail.send(message);
    expect(calls.filter((c) => c.url.includes('/token'))).toHaveLength(1);
  });

  test('a cached access token is never reused for a different grant', async () => {
    const { fetchImpl, calls } = google();
    const gmail = createGmail({ envPath, redirectUri: REDIRECT, fetchImpl });
    await connect(gmail);
    await gmail.send(message);
    calls.length = 0;
    // The grant in .env changed (hand edit, or a reconnect elsewhere): refresh with the new one.
    writeFileSync(envPath, `GOOGLE_CLIENT_ID=client-123\nGMAIL_REFRESH_TOKEN=${REFRESH}-new\nGMAIL_ADDRESS=pat@example.com\n`);
    await gmail.send(message);
    const refresh = calls.find((c) => c.url.includes('/token'));
    expect(String(refresh?.init?.body)).toContain(`refresh_token=${REFRESH}-new`);
  });

  test('refuses header injection', async () => {
    const gmail = createGmail({ envPath, redirectUri: REDIRECT, fetchImpl: google().fetchImpl });
    await connect(gmail);
    await expect(gmail.send({ ...message, to: ['pat@example.com\r\nBcc: attacker@example.com'] })).rejects.toMatchObject({ code: 'bad-header' });
    await expect(gmail.send({ ...message, subject: 'hi\nBcc: x@example.com' })).rejects.toMatchObject({ code: 'bad-header' });
  });

  test('not connected says so', async () => {
    await expect(createGmail({ envPath, redirectUri: REDIRECT, fetchImpl: google().fetchImpl }).send(message)).rejects.toMatchObject({ code: 'not-connected' });
  });
});

describe('Gmail — switching to an app password', () => {
  test('REGRESSION: the Google sign-in it replaces is revoked at Google, not just forgotten here', async () => {
    const { fetchImpl, calls } = google();
    const gmail = createGmail({ envPath, redirectUri: REDIRECT, fetchImpl });
    await connect(gmail);
    expect(await gmail.saveAppPassword('pat@example.com', 'abcd efgh ijkl mnop')).toMatchObject({ connected: true });
    const revoke = calls.find((c) => c.url.startsWith('https://oauth2.googleapis.com/revoke'));
    expect(String(revoke?.init?.body)).toContain(`token=${REFRESH}`);
    const env = readFileSync(envPath, 'utf8');
    expect(env).not.toContain(REFRESH);
    expect(env).toMatch(/^GMAIL_APP_PASSWORD=abcdefghijklmnop$/m);
  });
});

describe('Gmail — disconnecting', () => {
  test('revokes at Google and forgets the token here, even if Google is unreachable', async () => {
    const { fetchImpl, calls } = google({ revoke: () => { throw new Error('offline'); } });
    const gmail = createGmail({ envPath, redirectUri: REDIRECT, fetchImpl });
    await connect(gmail);
    await gmail.disconnect();
    const revoke = calls.find((c) => c.url.startsWith('https://oauth2.googleapis.com/revoke'));
    expect(revoke).toBeDefined();
    // The token travels in the POST body, never in a URL that proxies and logs keep.
    expect(revoke!.url).not.toContain(REFRESH);
    expect(String(revoke!.init?.body)).toContain(`token=${REFRESH}`);
    expect(readFileSync(envPath, 'utf8')).not.toContain(REFRESH);
    expect(gmail.status()).toEqual({ configured: true, connected: false });
  });
});

describe('buildMime', () => {
  test('several recipients share one To line; an empty list or a line break in any address is refused', () => {
    const base = { subject: 'Hi', text: 't', html: 'h' };
    expect(buildMime('a@example.com', { ...base, to: ['b@example.com', 'c@example.com'] }, 'B')).toMatch(/^To: b@example\.com, c@example\.com\r$/m);
    expect(() => buildMime('a@example.com', { ...base, to: [] }, 'B')).toThrow(/no address/);
    expect(() => buildMime('a@example.com', { ...base, to: ['b@example.com', 'c@example.com\nBcc: x@example.com'] }, 'B')).toThrow(/line break/);
  });

  test('plain ASCII subjects stay readable; bodies round-trip through base64', () => {
    const raw = buildMime('a@example.com', { to: ['b@example.com'], subject: 'Plain', text: 'héllo — ✓', html: '<b>hi</b>' }, 'B');
    expect(raw).toContain('Subject: Plain\r\n');
    const parts = raw.split('--B');
    const textBody = parts[1]!.split('\r\n\r\n')[1]!.replace(/\r\n/g, '');
    expect(Buffer.from(textBody, 'base64').toString('utf8')).toBe('héllo — ✓');
  });

  test('REGRESSION: a long subject is split into encoded-words of at most 75 characters, never mid-character', () => {
    const subject = '⚠ Checking may drop to −$1,300.00 on Thu, Oct 1 — and Northwind Mobile is due tomorrow (+2 more) ✓✓✓';
    const raw = buildMime('a@example.com', { to: ['b@example.com'], subject, text: 't', html: 'h' }, 'B');
    const header = /^Subject: (.*(?:\r\n .*)*)/m.exec(raw)![1]!;
    const words = header.split('\r\n ');
    expect(words.length).toBeGreaterThan(1);
    for (const word of words) {
      expect(word).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
      expect(word.length).toBeLessThanOrEqual(75);
      // Each word decodes on its own: no character is cut in half.
      expect(Buffer.from(word.slice(10, -2), 'base64').toString('utf8')).not.toContain('\uFFFD');
    }
    expect(words.map((word) => Buffer.from(word.slice(10, -2), 'base64').toString('utf8')).join('')).toBe(subject);
  });
});

describe('Gmail — with an app password (the easy setup)', () => {
  /** A fake SMTP transport: records how it was opened and what it sent. */
  function smtp(fail?: { code?: string; responseCode?: number }) {
    const opened: { user: string; pass: string }[] = [];
    const sent: Record<string, unknown>[] = [];
    const factory = (auth: { user: string; pass: string }) => {
      opened.push(auth);
      return {
        sendMail: async (message: Record<string, unknown>) => {
          if (fail) throw Object.assign(new Error('smtp said no'), fail);
          sent.push(message);
          return { messageId: 'x' };
        },
      };
    };
    return { factory, opened, sent };
  }
  const message = { to: ['pat@example.com'], subject: '⚠ Checking may drop — soon', text: 'plain', html: '<p>html</p>' };
  const withAppPassword = (password = 'abcd efgh ijkl mnop') =>
    writeFileSync(envPath, `GMAIL_ADDRESS=pat@example.com\nGMAIL_APP_PASSWORD=${password}\n`);

  test('two lines in .env are all it takes: connected, sending from that address', async () => {
    withAppPassword();
    const { factory, opened, sent } = smtp();
    const { fetchImpl, calls } = google();
    const gmail = createGmail({ envPath, redirectUri: REDIRECT, fetchImpl, smtp: factory });
    expect(gmail.status()).toEqual({ configured: true, connected: true, address: 'pat@example.com', via: 'app-password' });

    await gmail.send(message);
    // Google shows the password in groups of four; the spaces are not part of it.
    expect(opened).toEqual([{ user: 'pat@example.com', pass: 'abcdefghijklmnop' }]);
    expect(sent).toEqual([{ from: 'pat@example.com', to: ['pat@example.com'], subject: message.subject, text: 'plain', html: '<p>html</p>' }]);
    expect(calls).toEqual([]); // no Google sign-in involved
  });

  test('one email to several people', async () => {
    withAppPassword();
    const { factory, sent } = smtp();
    const gmail = createGmail({ envPath, redirectUri: REDIRECT, fetchImpl: google().fetchImpl, smtp: factory });
    await gmail.send({ ...message, to: ['pat@example.com', 'partner@example.com'] });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toEqual(['pat@example.com', 'partner@example.com']);
  });

  test('the app password never appears in status or errors', async () => {
    withAppPassword('secretsecretsecr');
    const gmail = createGmail({ envPath, redirectUri: REDIRECT, fetchImpl: google().fetchImpl, smtp: smtp({ code: 'EAUTH', responseCode: 535 }).factory });
    expect(JSON.stringify(gmail.status())).not.toContain('secretsecretsecr');
    const error = await gmail.send(message).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'app-password-rejected' });
    expect((error as Error).message).toMatch(/myaccount\.google\.com\/apppasswords/);
    expect((error as Error).message).not.toContain('secretsecretsecr');
  });

  test('a network problem says so', async () => {
    withAppPassword();
    const gmail = createGmail({ envPath, redirectUri: REDIRECT, fetchImpl: google().fetchImpl, smtp: smtp({ code: 'ETIMEDOUT' }).factory });
    await expect(gmail.send(message)).rejects.toMatchObject({ code: 'network' });
  });

  test('refuses header injection here too', async () => {
    withAppPassword();
    const { factory, sent } = smtp();
    const gmail = createGmail({ envPath, redirectUri: REDIRECT, fetchImpl: google().fetchImpl, smtp: factory });
    await expect(gmail.send({ ...message, to: ['pat@example.com\r\nBcc: attacker@example.com'] })).rejects.toMatchObject({ code: 'bad-header' });
    expect(sent).toEqual([]);
  });

  test('an address without a password (or the reverse) is not enough', () => {
    writeFileSync(envPath, 'GMAIL_ADDRESS=pat@example.com\n');
    expect(createGmail({ envPath, redirectUri: REDIRECT, fetchImpl: google().fetchImpl }).status()).toEqual({ configured: false, connected: false });
  });

  test('disconnect forgets the app password', async () => {
    withAppPassword();
    const gmail = createGmail({ envPath, redirectUri: REDIRECT, fetchImpl: google().fetchImpl, smtp: smtp().factory });
    await gmail.disconnect();
    expect(readFileSync(envPath, 'utf8')).not.toContain('abcd efgh');
    expect(gmail.status()).toEqual({ configured: false, connected: false });
  });
});
