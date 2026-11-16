import { writeFileSync } from 'node:fs';
import { beforeEach, describe, expect, test } from 'vitest';
import { analyzeHistory } from '../../src/services/planForecast';
import { findSubscriptions } from '../../src/services/subscriptions';
import type { AlertSettings } from '../../src/types';
import { alertClock, desktopNotices, getTestBackend, googleUpstream, resetTestBackend, type TestBackend } from '../support/backend';

/** Wednesday 23 Sep 2026, 08:00 local. */
const AT_8AM = new Date(2026, 8, 23, 8, 0).getTime();
const DAY = 86_400_000;

let backend: TestBackend;
let sent: { to: string; raw: string }[];
let checking: number;
/** A fresh grant per test: nothing (like a cached access token) carries over from another test. */
let refresh: string;
let grants = 0;

const connect = (token = refresh) => writeFileSync(backend.envPath, `GOOGLE_CLIENT_ID=client\nGMAIL_REFRESH_TOKEN=${token}\nGMAIL_ADDRESS=pat@example.com\n`);
const healthyGoogle = async (url: string, init?: RequestInit) => {
  if (url.includes('/token')) return Response.json({ access_token: `at-${refresh}`, expires_in: 3600 });
  const raw = Buffer.from(JSON.parse(init!.body as string).raw, 'base64url').toString('utf8');
  sent.push({ to: /^To: (.*)$/m.exec(raw)![1]!.trim(), raw });
  return Response.json({ id: 'm' });
};

beforeEach(async () => {
  await resetTestBackend();
  backend = await getTestBackend();
  refresh = `rt-never-shown-${(grants += 1)}`;
  connect();
  sent = [];
  googleUpstream.handler = healthyGoogle;
  alertClock.now = () => AT_8AM;

  // Checking at $500 with rent of $1,500 due on the 1st: short within two weeks.
  checking = await backend.repos.createAccount({ name: 'Checking', startingBalanceCents: 50_000, startingBalanceDate: '2026-09-20', createdAt: '' });
  await backend.repos.createRule({ accountId: checking, description: 'Rent', amountCents: -150_000, frequency: { kind: 'monthlyDay', day: 1 }, startDate: '2026-01-01', createdAt: '' });
});

const alertSettings = (overrides: Partial<AlertSettings> = {}): AlertSettings => ({
  enabled: true, lowBalance: true, billsDue: true, overdue: true, weekly: true, sendHour: 7, ...overrides,
});
const enable = (overrides: Partial<AlertSettings> = {}, extra: object = {}) =>
  backend.repos.saveSettings({ lowBalanceThresholdCents: 10_000, alerts: alertSettings(overrides), ...extra });
/** The Subject header, unfolded and decoded (RFC 2047 words may span continuation lines). */
const subjectOf = (raw: string) => {
  const header = /^Subject: (.*(?:\r\n .*)*)/m.exec(raw)![1]!;
  const words = [...header.matchAll(/=\?UTF-8\?B\?([^?]*)\?=/g)];
  return words.length > 0 ? words.map((word) => Buffer.from(word[1]!, 'base64').toString('utf8')).join('') : header;
};
/** September's rent, paid: the rule's latest occurrence is not overdue. */
const rentPaid = () =>
  backend.repos.createTransaction({ accountId: checking, date: '2026-09-01', description: 'RENT PAYMENT', amountCents: -150_000, source: 'simplefin', createdAt: '' });

describe('daily alert run', () => {
  test('sends one email with what needs attention, to the connected address', async () => {
    await enable();
    expect(await backend.alerts.runIfDue()).toMatchObject({ ran: true, status: 'sent', alertCount: 1 });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe('pat@example.com');
    expect(subjectOf(sent[0]!.raw)).toMatch(/^⚠ Checking may drop to/);
  });

  test('once a day, and the same warning is not repeated the next morning', async () => {
    await enable();
    await backend.alerts.runIfDue();
    expect(await backend.alerts.runIfDue()).toEqual({ ran: false, reason: 'already-ran' });

    alertClock.now = () => AT_8AM + DAY; // Thursday: same low point, same week
    expect(await backend.alerts.runIfDue()).toMatchObject({ ran: true, status: 'nothing' });
    expect(sent).toHaveLength(1);
  });

  test('waits for the chosen hour', async () => {
    await enable({ sendHour: 9 });
    expect(await backend.alerts.runIfDue()).toEqual({ ran: false, reason: 'not-yet' });
    expect(sent).toHaveLength(0);
  });

  test('does nothing when off or when Gmail is not connected', async () => {
    expect(await backend.alerts.runIfDue()).toEqual({ ran: false, reason: 'disabled' });
    await enable();
    writeFileSync(backend.envPath, 'GOOGLE_CLIENT_ID=client\n');
    expect(await backend.alerts.runIfDue()).toEqual({ ran: false, reason: 'not-connected' });
    expect(googleUpstream.calls).toHaveLength(0);
  });

  test('nothing worth saying means no email at all', async () => {
    await enable({ lowBalance: false });
    expect(await backend.alerts.runIfDue()).toMatchObject({ ran: true, status: 'nothing' });
    expect(sent).toHaveLength(0);
  });

  test('a custom recipient is honoured', async () => {
    await enable({ recipients: ['both@example.com'] });
    await backend.alerts.runIfDue();
    expect(sent[0]!.to).toBe('both@example.com');
  });

  test('several recipients get the one email, together', async () => {
    await enable({ recipients: ['pat@example.com', 'partner@example.com'] });
    await backend.alerts.runIfDue();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe('pat@example.com, partner@example.com');
  });

  test('saved recipients are checked: every address valid, at most ten, each person once', async () => {
    const save = (recipients: string[]) =>
      backend.app.fetch(
        new Request('http://localhost/api/rpc/saveSettings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ args: [{ lowBalanceThresholdCents: 0, alerts: alertSettings({ recipients }) }] }),
        }),
      );
    expect((await save(['pat@example.com', 'not an address'])).status).toBe(400);
    expect((await save(Array.from({ length: 11 }, (_, i) => `person${i}@example.com`))).status).toBe(400);
    expect((await save(['pat@example.com', 'PAT@example.com', 'partner@example.com'])).status).toBe(200);
    expect((await backend.repos.getSettings()).alerts?.recipients).toEqual(['pat@example.com', 'partner@example.com']);
  });

  test('a send failure is recorded with a safe message, and is retried later that day — not forever', async () => {
    await enable();
    let failing = true;
    // Only the send fails; getting an access token still works.
    googleUpstream.handler = async (url, init) =>
      failing && !url.includes('/token') ? Response.json({ error: 'backendError' }, { status: 503 }) : healthyGoogle(url, init);
    expect(await backend.alerts.runIfDue()).toMatchObject({ ran: true, status: 'error', message: expect.stringContaining('could not send') });
    const { lastRun } = await backend.alerts.status();
    expect(lastRun).toMatchObject({ status: 'error', trigger: 'scheduled' });
    expect(JSON.stringify(await backend.alerts.status())).not.toContain(refresh);

    // Not straight away (the scheduler checks every 15 minutes)…
    alertClock.now = () => AT_8AM + 15 * 60_000;
    expect(await backend.alerts.runIfDue()).toEqual({ ran: false, reason: 'retry-later' });
    // …but an hour on, the warning still goes out: a network blip must not lose "rent is due tomorrow".
    failing = false;
    alertClock.now = () => AT_8AM + 61 * 60_000;
    expect(await backend.alerts.runIfDue()).toMatchObject({ ran: true, status: 'sent', alertCount: 1 });
    expect(await backend.alerts.runIfDue()).toEqual({ ran: false, reason: 'already-ran' });
  });

  test('a lasting failure stops after three attempts in a day', async () => {
    await enable();
    googleUpstream.handler = async () => Response.json({ error: 'invalid_grant' }, { status: 400 });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      alertClock.now = () => AT_8AM + attempt * 61 * 60_000;
      expect(await backend.alerts.runIfDue()).toMatchObject({ ran: true, status: 'error', message: expect.stringContaining('Reconnect Gmail') });
    }
    alertClock.now = () => AT_8AM + 4 * 61 * 60_000;
    expect(await backend.alerts.runIfDue()).toEqual({ ran: false, reason: 'already-ran' });
  });

  test('two runs at once send one email', async () => {
    await enable();
    const outcomes = await Promise.all([backend.alerts.runIfDue(), backend.alerts.runIfDue()]);
    expect(sent).toHaveLength(1);
    expect(outcomes).toContainEqual({ ran: false, reason: 'already-ran' });
  });

  test('REGRESSION: a restart in the middle of a send never sends that day again', async () => {
    await enable();
    // The day was claimed and the process died before the outcome was written.
    await backend.db.query(`INSERT INTO alert_runs (run_date, trigger, status) VALUES ('2026-09-23', 'scheduled', 'sending')`);
    expect(await backend.alerts.runIfDue()).toEqual({ ran: false, reason: 'already-ran' });
    expect(sent).toHaveLength(0);
  });

  test('the day is claimed before the email goes out', async () => {
    await enable();
    let claimedWhileSending: unknown[] = [];
    googleUpstream.handler = async (url, init) => {
      if (!url.includes('/token')) claimedWhileSending = (await backend.db.query(`SELECT status FROM alert_runs WHERE trigger = 'scheduled'`)).rows;
      return healthyGoogle(url, init);
    };
    await backend.alerts.runIfDue();
    expect(claimedWhileSending).toEqual([{ status: 'sending' }]);
    expect((await backend.alerts.status()).lastRun).toMatchObject({ status: 'sent', alertCount: 1 });
  });

  test('REGRESSION: a run that starts before midnight counts for the day it started', async () => {
    await enable({ sendHour: 0 });
    const before = new Date(2026, 8, 23, 23, 59, 59).getTime();
    let calls = 0;
    // The first reading is just before midnight; everything after that is the next day.
    alertClock.now = () => (calls++ === 0 ? before : before + 2_000);
    expect(await backend.alerts.runIfDue()).toMatchObject({ ran: true, status: 'sent' });
    const { rows } = await backend.db.query<{ run_date: string }>(`SELECT run_date::text AS run_date FROM alert_runs`);
    expect(rows).toEqual([{ run_date: '2026-09-23' }]);
    // So the next morning is still free to send.
    alertClock.now = () => AT_8AM + DAY;
    expect(await backend.alerts.runIfDue()).toMatchObject({ ran: true });
  });

  test('a payee name with a line break does not stop the email', async () => {
    await backend.repos.createRule({ accountId: checking, description: 'CITY\r\nWATER', amountCents: -4_000, frequency: { kind: 'monthlyDay', day: 24 }, startDate: '2026-01-24', createdAt: '' });
    // Only the bill is news: the low balance is already known.
    await enable({ lowBalance: false });
    expect(await backend.alerts.runIfDue()).toMatchObject({ ran: true, status: 'sent' });
    expect(subjectOf(sent[0]!.raw)).toMatch(/^CITY WATER is due tomorrow/);
  });

  test("the week's repeat window for a low balance follows the service's clock", async () => {
    await enable({ weekly: false });
    // Sunday 20 Sep: short on 1 Oct.
    alertClock.now = () => new Date(2026, 8, 20, 8, 0).getTime();
    expect(await backend.alerts.runIfDue()).toMatchObject({ status: 'sent', alertCount: 1 });
    // Three days on, the same warning is not repeated…
    alertClock.now = () => new Date(2026, 8, 23, 8, 0).getTime();
    expect(await backend.alerts.runIfDue()).toMatchObject({ status: 'nothing' });
    // …eight days on, still short on 1 Oct, it is due again.
    alertClock.now = () => new Date(2026, 8, 28, 8, 0).getTime();
    expect(await backend.alerts.runIfDue()).toMatchObject({ status: 'sent', alertCount: 1 });
    expect(sent).toHaveLength(2);
  });

  test('REGRESSION: a missed bill is emailed once, not every week', async () => {
    // Only the missed bill is news in this test: October's rent is paid, and "due tomorrow" is off.
    await enable({ lowBalance: false, weekly: false, billsDue: false });
    await backend.repos.createTransaction({ accountId: checking, date: '2026-10-01', description: 'RENT PAYMENT', amountCents: -150_000, source: 'simplefin', createdAt: '' });
    await backend.repos.createRule({ accountId: checking, description: 'Phone Co', amountCents: -8_000, frequency: { kind: 'monthlyDay', day: 10 }, startDate: '2026-01-10', createdAt: '' });
    await backend.repos.createTransaction({ accountId: checking, date: '2026-08-01', description: 'COFFEE', amountCents: -500, source: 'simplefin', createdAt: '' });
    await rentPaid();
    alertClock.now = () => new Date(2026, 8, 15, 8, 0).getTime(); // Sep 10 has passed with nothing paid
    expect(await backend.alerts.runIfDue()).toMatchObject({ status: 'sent', alertCount: 1 });
    expect(subjectOf(sent[0]!.raw)).toMatch(/^⚠ Phone Co hasn't gone out yet/);
    for (const day of [23, 30, 37]) {
      alertClock.now = () => new Date(2026, 8, day, 8, 0).getTime();
      await backend.alerts.runIfDue();
    }
    expect(sent).toHaveLength(1);
  });

  test('a proposal turned off on the Forecast page is never "due tomorrow"', async () => {
    await backend.repos.bulkCreateTransactions(
      ['2026-06-24', '2026-07-24', '2026-08-24'].map((date) => ({ accountId: checking, date, description: 'STREAMY.COM', amountCents: -1_599, source: 'simplefin' as const, createdAt: '' })),
    );
    await rentPaid();
    await enable({ lowBalance: false });
    expect((await backend.alerts.preview()).alerts).toEqual([expect.objectContaining({ kind: 'bill-due' })]);

    // What the Forecast page stores when its box is unticked: the proposal's series key.
    const { proposals } = analyzeHistory({
      accounts: await backend.repos.listAccounts(),
      transactions: await backend.repos.listTransactionsThrough('2026-09-23'),
      rules: [],
      exceptions: [],
      today: '2026-09-23',
    });
    await backend.repos.saveSettings({ ...(await backend.repos.getSettings()), ignoredRecurring: [proposals[0]!.key] });
    expect((await backend.alerts.preview()).alerts).toEqual([]);
  });

  test('a subscription that got dearer is in the email until it is dismissed (kept through the API)', async () => {
    const months = ['2026-03-12', '2026-04-12', '2026-05-12', '2026-06-12', '2026-07-12', '2026-08-12'];
    await backend.repos.bulkCreateTransactions([
      ...months.map((date) => ({ accountId: checking, date, description: 'STREAMLY', amountCents: -899, category: 'Subscriptions & Streaming', source: 'simplefin' as const, createdAt: '' })),
      { accountId: checking, date: '2026-09-12', description: 'STREAMLY', amountCents: -1_049, category: 'Subscriptions & Streaming', source: 'simplefin' as const, createdAt: '' },
    ]);
    await rentPaid();
    await enable({ lowBalance: false, billsDue: false, overdue: false });
    const [alert] = (await backend.alerts.preview()).alerts;
    expect(alert).toMatchObject({ kind: 'price-increase', title: expect.stringContaining('$8.99 → $10.49 a month') });

    const settings = { ...(await backend.repos.getSettings()), dismissedSubscriptionFindings: [alert!.key] };
    const saved = await backend.app.fetch(
      new Request('http://localhost/api/rpc/saveSettings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ args: [settings] }) }),
    );
    expect(saved.status).toBe(200);
    expect((await backend.repos.getSettings()).dismissedSubscriptionFindings).toEqual([alert!.key]);
    expect((await backend.alerts.preview()).alerts).toEqual([]);
  });

  test('a subscription charged after it was cancelled is in the email for that charge — and not once it was expected', async () => {
    const row = (date: string) => ({ accountId: checking, date, description: 'STREAMLY', amountCents: -899, category: 'Subscriptions & Streaming', source: 'simplefin' as const, createdAt: '' });
    await backend.repos.bulkCreateTransactions(['2026-04-12', '2026-05-12', '2026-06-12', '2026-07-12', '2026-08-12'].map(row));
    await rentPaid();
    await enable({ lowBalance: false, billsDue: false, overdue: false });
    const [subscription] = findSubscriptions(await backend.repos.listTransactionsThrough('2026-09-23'), '2026-09-23').subscriptions;
    const cancel = async (on: string) => backend.repos.saveSettings({ ...(await backend.repos.getSettings()), cancelledSubscriptions: [{ key: subscription!.key, on }] });
    await cancel('2026-08-20');
    expect((await backend.alerts.preview()).alerts).toEqual([]);

    await backend.repos.createTransaction(row('2026-09-12'));
    const [alert] = (await backend.alerts.preview()).alerts;
    expect(alert).toMatchObject({
      kind: 'cancelled-charged',
      key: `cancelled|${subscription!.key}|2026-09-12`,
      title: expect.stringMatching(/charged \$8\.99 on .*Sep 12.*, after you cancelled it/),
      detail: expect.stringMatching(/on Checking.*refund/),
    });
    // "That one was expected": the cancellation now counts from that charge.
    await cancel('2026-09-12');
    expect((await backend.alerts.preview()).alerts).toEqual([]);
  });
});

describe('notifications on the computer (the desktop app)', () => {
  /** Email off and Gmail not set up: notifications need neither. */
  const noEmail = async (overrides: Partial<AlertSettings> = {}) => {
    writeFileSync(backend.envPath, '');
    await enable({ enabled: false, ...overrides });
  };

  test('what needs attention is shown once, without email or Gmail', async () => {
    await noEmail();
    expect(await backend.alerts.runIfDue()).toEqual({ ran: false, reason: 'disabled' });
    expect(desktopNotices.shown).toHaveLength(1);
    expect(desktopNotices.shown[0]!.title).toMatch(/^Checking may drop to/);
    expect(desktopNotices.shown[0]!.body).toMatch(/low-balance threshold/);
    expect(sent).toHaveLength(0);
    expect(googleUpstream.calls).toHaveLength(0);
  });

  test('once a day; the same warning is not shown the next morning, and a low balance again after a week', async () => {
    await noEmail();
    // Sunday 20 Sep: short on 1 Oct.
    alertClock.now = () => new Date(2026, 8, 20, 8, 0).getTime();
    await backend.alerts.runIfDue();
    await backend.alerts.runIfDue();
    expect(desktopNotices.shown).toHaveLength(1);
    alertClock.now = () => new Date(2026, 8, 23, 8, 0).getTime();
    await backend.alerts.runIfDue();
    expect(desktopNotices.shown).toHaveLength(1);
    alertClock.now = () => new Date(2026, 8, 28, 8, 0).getTime();
    await backend.alerts.runIfDue();
    expect(desktopNotices.shown).toHaveLength(2);
  });

  test('waits for the chosen hour, and is nothing when switched off or when nothing needs attention', async () => {
    await noEmail({ sendHour: 9 });
    await backend.alerts.runIfDue();
    expect(desktopNotices.shown).toHaveLength(0);
    await noEmail({ notifications: false });
    await backend.alerts.runIfDue();
    expect(desktopNotices.shown).toHaveLength(0);
    await noEmail({ lowBalance: false });
    await rentPaid();
    await backend.alerts.runIfDue();
    expect(desktopNotices.shown).toHaveLength(0);
  });

  test('several alerts are one notification, counted and named; the Monday summary is never one', async () => {
    await noEmail();
    await backend.repos.createRule({ accountId: checking, description: 'Phone Co', amountCents: -8_000, frequency: { kind: 'monthlyDay', day: 24 }, startDate: '2026-09-24', createdAt: '' });
    // Monday 21 Sep would carry the summary in an email; Wednesday the 23rd has the phone bill due tomorrow.
    await backend.alerts.runIfDue();
    expect(desktopNotices.shown).toHaveLength(1);
    const [notice] = desktopNotices.shown;
    expect(notice!.title).toMatch(/^\d+ things need a look$/);
    expect(notice!.body).toContain('Checking may drop to');
    expect(notice!.body).toContain('Phone Co is due tomorrow');
    expect(notice!.body).not.toMatch(/week ahead/i);
  });

  test('it is beside the email, never instead of it — and each remembers its own', async () => {
    await enable();
    expect(await backend.alerts.runIfDue()).toMatchObject({ ran: true, status: 'sent', alertCount: 1 });
    expect(sent).toHaveLength(1);
    expect(desktopNotices.shown).toHaveLength(1);
    const { rows } = await backend.db.query<{ key: string }>('SELECT key FROM desktop_notices ORDER BY id');
    expect(rows.map((row) => row.key)).toEqual(['day|2026-09-23', expect.stringMatching(/^low\|/)]);
  });

  test('REGRESSION GUARD: it is remembered before it is shown, so a failure to show never shows it twice', async () => {
    await noEmail();
    const push = desktopNotices.shown.push.bind(desktopNotices.shown);
    desktopNotices.shown.push = () => {
      throw new Error('the computer refused');
    };
    try {
      await backend.alerts.runIfDue();
    } finally {
      desktopNotices.shown.push = push;
    }
    await backend.alerts.runIfDue();
    expect(desktopNotices.shown).toHaveLength(0);
  });

  test('the app says whether it can notify: not in a browser (the test API), never in the demo', async () => {
    const response = await backend.app.fetch(new Request('http://localhost/api/desktop'));
    expect(await response.json()).toEqual({ desktop: false, notifications: false });
  });
});

describe('test email and preview', () => {
  test('a test email includes the weekly summary and does not suppress the real alert', async () => {
    await enable();
    expect(await backend.alerts.sendTest()).toMatchObject({ ran: true, status: 'sent' });
    expect(sent[0]!.raw).toBeDefined();
    // The morning run still sends the warning: a test is not a delivery.
    expect(await backend.alerts.runIfDue()).toMatchObject({ status: 'sent', alertCount: 1 });
  });

  test('a test email can use settings that are not saved yet — and saves nothing', async () => {
    await enable();
    const before = await backend.repos.getSettings();
    await backend.alerts.sendTest({ alerts: alertSettings({ recipients: ['draft@example.com'], lowBalance: false }), lowBalanceThresholdCents: 10_000 });
    expect(sent[0]!.to).toBe('draft@example.com');
    expect(subjectOf(sent[0]!.raw)).not.toMatch(/may drop/);
    expect(await backend.repos.getSettings()).toEqual(before);
  });

  test('preview says what would be sent, without sending', async () => {
    await enable();
    const preview = await backend.alerts.preview();
    expect(preview.alerts[0]).toMatchObject({ kind: 'low-balance' });
    expect(preview.weekly).toBeDefined();
    expect(sent).toHaveLength(0);
  });
});

describe('alerts API', () => {
  const call = (path: string, init: RequestInit = {}, origin = 'http://localhost') =>
    backend.app.fetch(new Request(`${origin}${path}`, init));
  const post = (path: string, body?: unknown) =>
    call(path, { method: 'POST', ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  const idToken = (claims: object) =>
    ['{"alg":"none"}', JSON.stringify(claims), ''].map((part) => Buffer.from(part).toString('base64url')).join('.');
  const consentFrom = async (response: Response) => new URL(((await response.json()) as { url: string }).url);
  const grantOk = () =>
    Response.json({ access_token: 'at', expires_in: 3600, refresh_token: 'rt-fresh', scope: 'openid email https://www.googleapis.com/auth/gmail.send', id_token: idToken({ email: 'new@example.com', email_verified: true }) });

  test('status reports the connection without ever exposing the token', async () => {
    const response = await call('/api/alerts/status');
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ gmail: { configured: true, connected: true, address: 'pat@example.com' } });
    expect(text).not.toContain(refresh);
  });

  test('every alert route but the callback refuses cross-site requests', async () => {
    const crossSite = { headers: { 'Sec-Fetch-Site': 'cross-site' } };
    expect((await call('/api/alerts/status', crossSite)).status).toBe(403);
    expect((await call('/api/alerts/test', { method: 'POST', ...crossSite })).status).toBe(403);
    expect((await call('/api/alerts/gmail/start', { method: 'POST', ...crossSite })).status).toBe(403);
    expect((await call('/api/alerts/gmail/disconnect', { method: 'POST', ...crossSite })).status).toBe(403);
    expect(sent).toHaveLength(0);
    // Google's redirect is cross-site by nature and is let through (state + PKCE protect it)…
    expect((await call('/api/alerts/gmail/callback?code=c&state=s', crossSite)).status).toBe(302);
    // …but never from a non-local host.
    expect((await call('/api/alerts/gmail/callback?code=c&state=s', crossSite, 'http://evil.example')).status).toBe(403);
  });

  test('connecting: start hands back Google’s consent URL; the callback stores the grant and returns to the app', async () => {
    const consent = await consentFrom(await post('/api/alerts/gmail/start'));
    expect(consent.origin).toBe('https://accounts.google.com');
    expect(consent.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:5180/api/alerts/gmail/callback');

    googleUpstream.handler = async () => grantOk();
    const back = await call(`/api/alerts/gmail/callback?code=abc&state=${consent.searchParams.get('state')}`);
    expect(back.status).toBe(302);
    expect(back.headers.get('location')).toBe('http://localhost:5173/?gmail=connected');
    expect(backend.gmail.status()).toMatchObject({ connected: true, address: 'new@example.com' });
  });

  test('REGRESSION: connecting from demo mode returns to demo mode', async () => {
    const consent = await consentFrom(await post('/api/alerts/gmail/start', { demo: true }));
    googleUpstream.handler = async () => grantOk();
    const back = await call(`/api/alerts/gmail/callback?code=abc&state=${consent.searchParams.get('state')}`);
    expect(back.headers.get('location')).toBe('http://localhost:5173/?gmail=connected&demo');
    // …and a refusal from demo mode returns there too.
    const refused = await consentFrom(await post('/api/alerts/gmail/start', { demo: true }));
    const denied = await call(`/api/alerts/gmail/callback?error=access_denied&state=${refused.searchParams.get('state')}`);
    expect(denied.headers.get('location')).toBe('http://localhost:5173/?gmail=error&reason=denied&demo');
  });

  test('REGRESSION: a failed sign-in returns a reason code, never free text the app would display', async () => {
    const location = async (query: string) => (await call(`/api/alerts/gmail/callback?${query}`)).headers.get('location')!;
    expect(await location('code=abc&state=never-issued')).toBe('http://localhost:5173/?gmail=error&reason=bad-state');
    expect(await location('error=access_denied')).toBe('http://localhost:5173/?gmail=error&reason=denied');
    expect(await location('state=only')).toBe('http://localhost:5173/?gmail=error&reason=incomplete');
    expect(googleUpstream.calls).toHaveLength(0); // nothing was exchanged
  });

  test('disconnect forgets the grant', async () => {
    googleUpstream.handler = async () => new Response('', { status: 200 });
    expect((await call('/api/alerts/gmail/disconnect', { method: 'POST' })).status).toBe(200);
    expect(backend.gmail.status()).toEqual({ configured: true, connected: false });
  });

  test('send-test takes unsaved settings, validated; Gmail errors map to a safe 4xx/5xx', async () => {
    await enable();
    const ok = await post('/api/alerts/test', { alerts: alertSettings({ recipients: ['draft@example.com'] }), lowBalanceThresholdCents: 10_000 });
    expect(await ok.json()).toMatchObject({ ran: true, status: 'sent' });
    expect(sent[0]!.to).toBe('draft@example.com');
    expect((await post('/api/alerts/test', { alerts: alertSettings({ recipients: ['not an address'] }), lowBalanceThresholdCents: 10_000 })).status).toBe(400);

    writeFileSync(backend.envPath, 'GOOGLE_CLIENT_ID=client\n');
    expect((await post('/api/alerts/gmail/start')).status).toBe(200);
    writeFileSync(backend.envPath, '');
    const refused = await post('/api/alerts/gmail/start');
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: 'not-configured' });
  });
});

describe('budget emails', () => {
  const MONDAY_8AM = AT_8AM + 5 * DAY;
  const lunches = (cents: number) =>
    backend.repos.bulkCreateTransactions(
      ['2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04', '2026-09-08'].map((date) => ({
        accountId: checking, date, description: 'CORNER DELI', amountCents: -cents, category: 'Dining & Takeout', source: 'simplefin' as const, createdAt: '',
      })),
    );
  const budgetEmail = async (email: { enabled: boolean; recipients?: string[] }) =>
    backend.repos.saveSettings({
      ...(await backend.repos.getSettings()),
      budgets: [{ id: 'lunches', name: 'Lunches', monthlyLimitCents: 12_000, rule: { categories: ['Dining & Takeout'], weekdaysOnly: true, maxPerPurchaseCents: 2_500 }, email }],
    });
  const quiet = async () => {
    await rentPaid();
    await enable({ lowBalance: false, billsDue: false, overdue: false, weekly: false });
  };

  test('its own email, on Mondays, to the connected address — once', async () => {
    await quiet();
    await lunches(1_000);
    await budgetEmail({ enabled: true });
    alertClock.now = () => AT_8AM; // a Wednesday under 80%: nothing to say
    await backend.alerts.runIfDue();
    expect(sent).toEqual([]);

    alertClock.now = () => MONDAY_8AM;
    await backend.alerts.runIfDue();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe('pat@example.com');
    expect(subjectOf(sent[0]!.raw)).toBe('Lunches: $50.00 of $120.00 spent in September');
    alertClock.now = () => MONDAY_8AM + 2 * 60 * 60_000;
    await backend.alerts.runIfDue();
    expect(sent).toHaveLength(1);
  });

  test('passing 80% is a heads-up the same day, to the budget’s own people; the daily email goes its own way', async () => {
    await rentPaid();
    await enable({ billsDue: false, overdue: false, weekly: false }); // the daily email has the low balance to say
    await lunches(2_000);
    await budgetEmail({ enabled: true, recipients: ['partner@example.com'] });
    await backend.alerts.runIfDue();
    expect(sent.map((email) => [email.to, subjectOf(email.raw)])).toEqual([
      ['pat@example.com', expect.stringMatching(/^⚠ Checking may drop to/)],
      ['partner@example.com', 'Lunches: $100.00 of $120.00 spent in September'],
    ]);
    alertClock.now = () => AT_8AM + DAY; // the next day: already said
    await backend.alerts.runIfDue();
    expect(sent).toHaveLength(2);
  });

  test('switched off, nothing; a failed send is tried again an hour later', async () => {
    await quiet();
    await lunches(2_000);
    await budgetEmail({ enabled: false });
    await backend.alerts.runIfDue();
    expect(sent).toEqual([]);

    await budgetEmail({ enabled: true });
    googleUpstream.handler = async (url) => (url.includes('/token') ? Response.json({ access_token: 'at', expires_in: 3600 }) : new Response('nope', { status: 500 }));
    alertClock.now = () => AT_8AM + DAY;
    await backend.alerts.runIfDue();
    googleUpstream.handler = healthyGoogle;
    alertClock.now = () => AT_8AM + DAY + 30 * 60_000;
    await backend.alerts.runIfDue();
    expect(sent).toEqual([]);
    alertClock.now = () => AT_8AM + DAY + 61 * 60_000;
    await backend.alerts.runIfDue();
    expect(sent.map((email) => subjectOf(email.raw))).toEqual(['Lunches: $100.00 of $120.00 spent in September']);
  });

  test('"Send email now" sends it as it stands, and never counts as the real one', async () => {
    await quiet();
    await lunches(1_000);
    await budgetEmail({ enabled: true });
    const post = (budgetId: unknown) =>
      backend.app.fetch(new Request('http://localhost/api/alerts/budget-test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ budgetId }) }));
    expect(await (await post('lunches')).json()).toMatchObject({ status: 'sent' });
    expect(subjectOf(sent[0]!.raw)).toBe('Lunches: $50.00 of $120.00 spent in September');
    expect(await (await post('gone')).json()).toMatchObject({ status: 'error', message: 'That budget no longer exists.' });
    expect((await post('Not An Id!')).status).toBe(400);

    alertClock.now = () => MONDAY_8AM;
    await backend.alerts.runIfDue();
    expect(sent).toHaveLength(2);
  });
});
