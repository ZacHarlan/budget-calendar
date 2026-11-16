import { createHash, randomBytes } from 'node:crypto';
import nodemailer from 'nodemailer';
import { parseEnv, readEnvFile, updateEnvFile } from '../envFile';
import type { GmailStatus } from '../../src/types';

/**
 * Sending email through the user's own Gmail. Two ways, never the account
 * password:
 *
 * The easy way — an app password. Google generates a 16-character code for
 * one app (myaccount.google.com/apppasswords); two lines in `.env`
 * (GMAIL_ADDRESS, GMAIL_APP_PASSWORD) and mail goes out through Gmail's own
 * SMTP server. It can be revoked any time from the Google account. It is
 * broader than it needs to be (an app password could also read mail), which
 * is why the other way exists.
 *
 * The send-only way — Google sign-in. The user creates an OAuth client
 * ("Desktop app") and puts its id and secret in `.env`; "Connect Gmail" runs
 * Google's consent screen with PKCE and the loopback redirect comes straight
 * back here. Only a refresh token for the gmail.send scope is kept: it can
 * send mail and nothing else. When both are set up, this one is used.
 */

export const GOOGLE_CLIENT_ID_KEY = 'GOOGLE_CLIENT_ID';
export const GOOGLE_CLIENT_SECRET_KEY = 'GOOGLE_CLIENT_SECRET';
export const GMAIL_REFRESH_TOKEN_KEY = 'GMAIL_REFRESH_TOKEN';
export const GMAIL_ADDRESS_KEY = 'GMAIL_ADDRESS';
export const GMAIL_APP_PASSWORD_KEY = 'GMAIL_APP_PASSWORD';
const APP_PASSWORDS_URL = 'https://myaccount.google.com/apppasswords';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
/** Send-only, plus the email address to send from. Nothing that reads mail. */
const SCOPES = 'openid email https://www.googleapis.com/auth/gmail.send';
/** A consent screen left open longer than this has to be started again. */
const PENDING_TTL_MS = 10 * 60_000;

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** A failure with a message safe and useful to show the user; never contains a token. */
export class GmailError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface EmailMessage {
  /** One email, every address in its To line. */
  to: string[];
  subject: string;
  text: string;
  html: string;
}

/** What sends over SMTP: nodemailer's transport, or a stand-in in tests. */
type SmtpFactory = (auth: { user: string; pass: string }) => {
  sendMail(message: { from: string; to: string[]; subject: string; text: string; html: string }): Promise<unknown>;
};

const gmailSmtp: SmtpFactory = (auth) => nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth });

interface GmailDeps {
  envPath: string;
  /** Where Google sends the browser back: http://127.0.0.1:<api port>/api/alerts/gmail/callback */
  redirectUri: string;
  fetchImpl?: FetchLike;
  smtp?: SmtpFactory;
  now?: () => number;
}

/** SMTP failures that mean "could not get there", as opposed to "Gmail said no". */
const NETWORK_CODES = new Set(['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND']);

const base64url = (buffer: Buffer): string => buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Bytes per RFC 2047 encoded-word: 45 bytes → 60 base64 characters, inside the 75-character limit with the "=?UTF-8?B?…?=" wrapper. */
const ENCODED_WORD_BYTES = 45;

/**
 * RFC 2047 encoded-words, so a subject with "⚠" or "—" survives every mail
 * client. Each word stays within the standard's 75 characters, split between
 * characters (never inside one), and folded onto continuation lines.
 */
function encodeHeader(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  const words: string[] = [];
  let word = '';
  for (const character of value) {
    if (word && Buffer.byteLength(word + character, 'utf8') > ENCODED_WORD_BYTES) {
      words.push(word);
      word = '';
    }
    word += character;
  }
  if (word) words.push(word);
  return words.map((part) => `=?UTF-8?B?${Buffer.from(part, 'utf8').toString('base64')}?=`).join('\r\n ');
}

/** A header value must never smuggle in a line break (header injection). */
function headerSafe(value: string, what: string): string {
  if (/[\r\n]/.test(value)) throw new GmailError('bad-header', `The ${what} contains a line break.`);
  return value;
}

function recipientsLine(to: string[]): string {
  if (to.length === 0) throw new GmailError('bad-header', 'There is no address to send to.');
  return to.map((address) => headerSafe(address, 'recipient')).join(', ');
}

/** A plain-text and HTML email, base64 bodies so UTF-8 and long lines are safe. */
export function buildMime(from: string, message: EmailMessage, boundary = `bc_${randomBytes(12).toString('hex')}`): string {
  const wrap = (text: string) => Buffer.from(text, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  return [
    `From: ${headerSafe(from, 'sender')}`,
    `To: ${recipientsLine(message.to)}`,
    `Subject: ${encodeHeader(headerSafe(message.subject, 'subject'))}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap(message.text),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap(message.html),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

/**
 * The email in an ID token's payload. The token came straight from Google's
 * token endpoint over TLS in exchange for our own code, so per OpenID
 * Connect (§3.1.3.7) TLS stands in for verifying the signature.
 */
function emailFromIdToken(idToken: string | undefined): string | null {
  const payload = idToken?.split('.')[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { email?: unknown; email_verified?: unknown };
    return typeof claims.email === 'string' && claims.email_verified !== false ? claims.email : null;
  } catch {
    return null;
  }
}

export type Gmail = ReturnType<typeof createGmail>;

export function createGmail({ envPath, redirectUri, fetchImpl = fetch, smtp = gmailSmtp, now = Date.now }: GmailDeps) {
  /** state → PKCE verifier (and where to return to), one-time; held in memory only. */
  const pending = new Map<string, { verifier: string; createdAt: number; demo: boolean }>();
  /** Short-lived access token, tied to the grant it came from so a reconnect never reuses it. */
  let accessToken: { value: string; expiresAt: number; grant: string } | null = null;

  const env = () => parseEnv(readEnvFile(envPath));
  /** Ends a Google sign-in grant at Google — best effort: a grant forgotten here is never used again either way. */
  const revoke = async (refreshToken: string) => {
    // In the body, not the URL: URLs end up in logs.
    await fetchImpl(REVOKE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: refreshToken }).toString(),
    }).catch(() => undefined);
  };
  /** The app password as Google shows it has spaces between groups of four; they are not part of it. */
  const appPassword = (values: Record<string, string>) => (values[GMAIL_APP_PASSWORD_KEY] ?? '').replace(/\s+/g, '');

  async function sendWithAppPassword(from: string, password: string, message: EmailMessage): Promise<void> {
    // Checked before sending, so a refused header is reported as itself.
    buildMime(from, message);
    try {
      await smtp({ user: from, pass: password }).sendMail({ from, to: message.to, subject: message.subject, text: message.text, html: message.html });
    } catch (error) {
      const { code, responseCode } = error as { code?: string; responseCode?: number };
      if (code === 'EAUTH' || responseCode === 535 || responseCode === 534) {
        throw new GmailError(
          'app-password-rejected',
          `Gmail didn't accept the app password. Create a new one at ${APP_PASSWORDS_URL} and paste it in Settings › Email alerts — for the same Google account as the address there.`,
        );
      }
      if (code && NETWORK_CODES.has(code)) throw new GmailError('network', 'Could not reach Gmail. Check the connection and try again.');
      throw new GmailError('send-failed', 'Gmail could not send the email.');
    }
  }
  const client = () => {
    const values = env();
    const id = values[GOOGLE_CLIENT_ID_KEY];
    if (!id) throw new GmailError('not-configured', 'Signing in with Google isn’t set up in this copy of the app. Use a Gmail app password instead (Settings › Email alerts).');
    return { id, secret: values[GOOGLE_CLIENT_SECRET_KEY] };
  };

  async function tokenRequest(params: Record<string, string>): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await fetchImpl(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(params).toString(),
      });
    } catch {
      throw new GmailError('network', 'Could not reach Google. Check the connection and try again.');
    }
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (response.ok) return body;
    // The technical reason goes to the log (diagnostics); people get words.
    console.warn(`[gmail] token request refused: ${typeof body.error === 'string' ? body.error : `HTTP ${response.status}`}`);
    if (body.error === 'invalid_grant') {
      // (Weekly, it means the Google project's OAuth app is still in Testing — docs/DEVELOPING.md › Email.)
      throw new GmailError('revoked', 'Gmail access has expired or was revoked. Reconnect Gmail in Settings › Email alerts, or use a Gmail app password instead.');
    }
    if (body.error === 'invalid_client') throw new GmailError('bad-client', 'Google refused this copy of the app’s sign-in setup. Use a Gmail app password instead (Settings › Email alerts).');
    throw new GmailError('token-failed', 'Google refused the request. Try again in a moment.');
  }

  return {
    status(): GmailStatus {
      const values = env();
      const address = values[GMAIL_ADDRESS_KEY];
      if (values[GMAIL_REFRESH_TOKEN_KEY]) {
        return { configured: true, connected: true, ...(address && { address }), via: 'google-sign-in' };
      }
      if (address && appPassword(values)) return { configured: true, connected: true, address, via: 'app-password' };
      return {
        configured: Boolean(values[GOOGLE_CLIENT_ID_KEY]),
        connected: false,
      };
    },

    /** The consent-screen URL to send the browser to. `demo`: the app was in demo mode, and should come back to it. */
    startAuth(options: { demo?: boolean } = {}): string {
      const { id } = client();
      for (const [state, entry] of pending) if (now() - entry.createdAt > PENDING_TTL_MS) pending.delete(state);
      const state = base64url(randomBytes(24));
      const verifier = base64url(randomBytes(48));
      pending.set(state, { verifier, createdAt: now(), demo: options.demo === true });
      const query = new URLSearchParams({
        client_id: id,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: SCOPES,
        state,
        code_challenge: base64url(createHash('sha256').update(verifier).digest()),
        code_challenge_method: 'S256',
        // Always re-issue a refresh token, even when reconnecting an account that consented before.
        access_type: 'offline',
        prompt: 'consent',
      });
      return `${AUTH_URL}?${query.toString()}`;
    },

    /** Whether the sign-in with this state began in demo mode (false for an unknown state). */
    startedInDemo(state: string | null): boolean {
      return state !== null && pending.get(state)?.demo === true;
    },

    /** Forgets a sign-in that Google ended without a code (refused, or cut short). */
    cancelAuth(state: string | null): void {
      if (state !== null) pending.delete(state);
    },

    /** Google's redirect: exchange the code, keep only the refresh token and the address. */
    async completeAuth(code: string, state: string): Promise<string> {
      const entry = pending.get(state);
      pending.delete(state); // one-time, success or not
      if (!entry || now() - entry.createdAt > PENDING_TTL_MS) {
        throw new GmailError('bad-state', 'That sign-in link is stale or was not started here. Start Connect Gmail again.');
      }
      const { id, secret } = client();
      const tokens = await tokenRequest({
        client_id: id,
        ...(secret && { client_secret: secret }),
        code,
        code_verifier: entry.verifier,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
      });
      const refreshToken = typeof tokens.refresh_token === 'string' ? tokens.refresh_token : null;
      const address = emailFromIdToken(typeof tokens.id_token === 'string' ? tokens.id_token : undefined);
      if (!refreshToken) throw new GmailError('no-refresh-token', 'Google did not grant lasting access. Try Connect Gmail again.');
      if (!address) throw new GmailError('no-address', 'Google did not share the email address to send from. Try Connect Gmail again.');
      if (typeof tokens.scope === 'string' && !tokens.scope.includes('gmail.send')) {
        throw new GmailError('no-send-scope', 'Permission to send email was not granted. Try again and allow "Send email on your behalf".');
      }
      updateEnvFile(envPath, { [GMAIL_REFRESH_TOKEN_KEY]: refreshToken, [GMAIL_ADDRESS_KEY]: address });
      accessToken =
        typeof tokens.access_token === 'string'
          ? { value: tokens.access_token, expiresAt: now() + (Number(tokens.expires_in) || 3_600) * 1_000, grant: refreshToken }
          : null;
      return address;
    },

    async send(message: EmailMessage): Promise<void> {
      const values = env();
      const refreshToken = values[GMAIL_REFRESH_TOKEN_KEY];
      const from = values[GMAIL_ADDRESS_KEY];
      if (!refreshToken && from && appPassword(values)) return sendWithAppPassword(from, appPassword(values), message);
      if (!refreshToken || !from) throw new GmailError('not-connected', 'Gmail is not set up yet. See Email alerts in Settings.');

      if (!accessToken || accessToken.grant !== refreshToken || accessToken.expiresAt - 60_000 <= now()) {
        accessToken = null;
        const { id, secret } = client();
        const tokens = await tokenRequest({ client_id: id, ...(secret && { client_secret: secret }), refresh_token: refreshToken, grant_type: 'refresh_token' });
        if (typeof tokens.access_token !== 'string') throw new GmailError('token-failed', 'Google did not return an access token.');
        accessToken = { value: tokens.access_token, expiresAt: now() + (Number(tokens.expires_in) || 3_600) * 1_000, grant: refreshToken };
      }

      // Built before the network call, so a refused header is reported as itself — not as a network error.
      const raw = base64url(Buffer.from(buildMime(from, message), 'utf8'));
      let response: Response;
      try {
        response = await fetchImpl(SEND_URL, {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken.value}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ raw }),
        });
      } catch {
        throw new GmailError('network', 'Could not reach Gmail. Check the connection and try again.');
      }
      if (response.status === 401) {
        accessToken = null; // expired early: the next attempt refreshes
        throw new GmailError('unauthorized', 'Gmail rejected the credentials. Try again; if it keeps failing, reconnect Gmail in Settings.');
      }
      if (!response.ok) console.warn(`[gmail] send refused: HTTP ${response.status}`);
      // 403: most often the Gmail API isn't enabled for the Google project behind the sign-in.
      if (response.status === 403) throw new GmailError('forbidden', 'Gmail refused to send from this sign-in. Use a Gmail app password instead (Settings › Email alerts).');
      if (!response.ok) throw new GmailError('send-failed', 'Gmail could not send the email. Try again in a moment.');
    },

    /**
     * Sends from `address` with a Google app password from now on (Settings ›
     * Email): written to .env, never returned. Replaces a Google sign-in grant,
     * if there was one, so the method just set up is the one used — and
     * revokes that grant at Google, as Disconnect does, rather than leaving it
     * live there (and in any old copy of .env).
     */
    async saveAppPassword(address: string, password: string): Promise<GmailStatus> {
      const replaced = env()[GMAIL_REFRESH_TOKEN_KEY];
      accessToken = null;
      updateEnvFile(envPath, { [GMAIL_ADDRESS_KEY]: address, [GMAIL_APP_PASSWORD_KEY]: password.replace(/\s+/g, ''), [GMAIL_REFRESH_TOKEN_KEY]: '' });
      if (replaced) await revoke(replaced);
      return this.status();
    },

    /**
     * Forgets the grant or app password here (and revokes a grant at Google,
     * even if Google is unreachable). An app password is revoked from the
     * Google account's app-passwords page.
     */
    async disconnect(): Promise<void> {
      const refreshToken = env()[GMAIL_REFRESH_TOKEN_KEY];
      accessToken = null;
      updateEnvFile(envPath, { [GMAIL_REFRESH_TOKEN_KEY]: '', [GMAIL_ADDRESS_KEY]: '', [GMAIL_APP_PASSWORD_KEY]: '' });
      if (refreshToken) await revoke(refreshToken);
    },
  };
}
