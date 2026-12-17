import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { z } from 'zod';
import { AiError, type AiClient, type AiToolRequest } from '../../server/ai/client';
import { createAiProvider } from '../../server/ai/models';
import { createApp } from '../../server/app';
import { createAttention, firstSentence } from '../../server/attention';
import { createBackups } from '../../server/backup';
import type { Db } from '../../server/db/client';
import { loadAiConfig } from '../../server/env';
import { updateEnvFile } from '../../server/envFile';
import { createOfxImporter } from '../../server/import/ofxImport';
import type { AttentionProblem, SimplefinAccountSet } from '../../src/types';
import { alertClock, fakeAi, getTestBackend, resetTestBackend, simplefinUpstream, smtpUpstream, TEST_ACCESS_URL, type TestBackend } from '../support/backend';

/**
 * GET /api/attention: what has stopped working, from what the app already
 * knows — never a call to the model, SimpleFIN or Gmail. Each source appears
 * while its problem lasts and goes when it is put right. Invented data only.
 */

let backend: TestBackend;

beforeEach(async () => {
  await resetTestBackend();
  backend = await getTestBackend();
  simplefinUpstream.handler = async () => {
    throw new Error('the attention check must never reach SimpleFIN');
  };
});

const problems = async (): Promise<AttentionProblem[]> => {
  const response = await backend.app.fetch(new Request('http://localhost/api/attention'));
  expect(response.status).toBe(200);
  return ((await response.json()) as { problems: AttentionProblem[] }).problems;
};
const only = async (area: AttentionProblem['area']) => (await problems()).filter((problem) => problem.area === area);

/** What people read never carries a code, an address or a path to follow. */
const plain = (message: string) => {
  expect(message).not.toMatch(/https?:|Settings ›|con\.auth|\b[45]\d\d\b|undefined|null/);
  expect(message).toMatch(/[.!?]$/);
};

test('nothing wrong: no problems — and asking reaches nothing outside', async () => {
  expect(await problems()).toEqual([]);
  expect(simplefinUpstream.calls).toEqual([]);
  expect(smtpUpstream.sent).toEqual([]);
});

describe('email: while the latest email attempt failed', () => {
  /** Wednesday 23 Sep 2026, 08:00 local — a fixed moment, so this holds on any day it runs. */
  const AT_8AM = new Date(2026, 8, 23, 8, 0).getTime();

  beforeEach(async () => {
    writeFileSync(backend.envPath, `SIMPLEFIN_ACCESS_URL=${TEST_ACCESS_URL}\nGMAIL_ADDRESS=pat@example.com\nGMAIL_APP_PASSWORD=abcdefghijklmnop\n`);
    alertClock.now = () => AT_8AM;
    // Checking at $500 with $1,500 of rent due on the 1st: the day's email has something to say.
    const checking = await backend.repos.createAccount({ name: 'Acme Checking', startingBalanceCents: 50_000, startingBalanceDate: '2026-09-20', createdAt: '' });
    await backend.repos.createRule({ accountId: checking, description: 'Rent', amountCents: -150_000, frequency: { kind: 'monthlyDay', day: 1 }, startDate: '2026-01-01', createdAt: '' });
    await backend.repos.saveSettings({ lowBalanceThresholdCents: 10_000, alerts: { enabled: true, lowBalance: true, billsDue: true, overdue: true, weekly: true, sendHour: 7 } });
  });
  afterEach(() => writeFileSync(backend.envPath, `SIMPLEFIN_ACCESS_URL=${TEST_ACCESS_URL}\n`));

  test('Gmail refusing the app password shows, in plain words, until an email goes out again', async () => {
    smtpUpstream.fail = { responseCode: 535 };
    expect(await backend.alerts.runIfDue()).toMatchObject({ ran: true, status: 'error' });

    const [email] = await only('email');
    expect(email).toMatchObject({ id: 'email', area: 'email', section: 'email' });
    expect(email!.message).toBe("The daily email couldn’t be sent. Gmail didn't accept the app password. Check the email settings, then send a test email.");
    plain(email!.message);

    // Fixed (a new app password), and the test email goes out: gone.
    delete smtpUpstream.fail;
    expect(await backend.alerts.sendTest()).toMatchObject({ status: 'sent' });
    expect(await only('email')).toEqual([]);
  });

  test('not while the daily email is switched off', async () => {
    smtpUpstream.fail = { responseCode: 535 };
    await backend.alerts.runIfDue();
    expect(await only('email')).toHaveLength(1);
    await backend.repos.saveSettings({ lowBalanceThresholdCents: 10_000, alerts: { enabled: false, lowBalance: true, billsDue: true, overdue: true, weekly: true, sendHour: 7 } });
    expect(await only('email')).toEqual([]);
  });
});

describe('ai: the service turned the key down on the last model call', () => {
  const request: AiToolRequest<object> = {
    system: 'Invented instructions.',
    user: 'Invented question.',
    tool: { name: 'answer', description: 'Answer.', input_schema: { type: 'object' } },
    schema: z.object({}),
    maxTokens: 10,
    effort: 'low',
  };
  const refusing = (code = 'auth'): AiClient => ({
    model: 'anthropic.claude-opus-5',
    callTool: async () => {
      throw new AiError(code, 'Amazon Bedrock rejected the request.');
    },
  });
  const working: AiClient = {
    model: 'anthropic.claude-opus-5',
    callTool: async <T,>() => ({ data: {} as T, usage: { inputTokens: 1, outputTokens: 1, requests: 1 } }),
  };
  const call = async () => {
    const { client } = await backend.ai.job();
    return client!.callTool(request);
  };

  test('a refused key shows; the next call that works clears it', async () => {
    fakeAi.client = refusing();
    await expect(call()).rejects.toMatchObject({ code: 'auth' });
    const [ai] = await only('ai');
    expect(ai).toMatchObject({ id: 'ai', area: 'ai', section: 'ai' });
    expect(ai!.message).toBe('Amazon Bedrock turned down the app’s key, so reports, the chat and reading receipts have stopped. Paste a new key in the AI settings.');
    plain(ai!.message);

    fakeAi.client = working;
    await call();
    expect(await only('ai')).toEqual([]);
  });

  test('other failures (the network, a busy service) are not about the key', async () => {
    fakeAi.client = refusing('network');
    await expect(call()).rejects.toMatchObject({ code: 'network' });
    fakeAi.client = refusing('rate-limit');
    await expect(call()).rejects.toMatchObject({ code: 'rate-limit' });
    expect(await only('ai')).toEqual([]);
  });

  test('a new key — saved in Settings, or changed in .env — ends it; the check itself never calls the model or its listing', async () => {
    const envPath = join(mkdtempSync(join(tmpdir(), 'budget-attention-')), '.env');
    writeFileSync(envPath, 'AI_PROVIDER=bedrock\nAWS_BEARER_TOKEN_BEDROCK=invented-old-key\n');
    const listings: string[] = [];
    let client: AiClient = refusing();
    const ai = createAiProvider({
      loadConfig: (pending) => loadAiConfig(envPath, {}, pending),
      chosen: async () => ({ prompts: {} }),
      createClient: () => client,
      saveConfig: (values) => updateEnvFile(envPath, values),
      fetchImpl: async (url) => {
        listings.push(url);
        return Response.json({ data: [{ id: 'anthropic.claude-opus-5' }] });
      },
    });
    const refuse = async () => expect((await ai.job()).client!.callTool(request)).rejects.toBeInstanceOf(AiError);

    await refuse();
    expect(ai.keyRefused()).toBe('Amazon Bedrock');
    expect(listings).toEqual([]);

    // Changed by hand in .env: the refusal was about the old key.
    updateEnvFile(envPath, { AWS_BEARER_TOKEN_BEDROCK: 'invented-other-key' });
    expect(ai.keyRefused()).toBeNull();

    await refuse();
    expect(ai.keyRefused()).toBe('Amazon Bedrock');
    // Settings › AI saves a key (checked with the free listing, as always): gone.
    expect(await ai.saveConnection({ provider: 'bedrock', apiKey: 'invented-new-key' })).toMatchObject({ saved: true });
    expect(ai.keyRefused()).toBeNull();

    await refuse();
    await ai.removeConnection('bedrock');
    expect(ai.keyRefused()).toBeNull();
    client = working;
  });
});

describe('bank: the last sync failed, or the bank said a connection needs attention', () => {
  const noon = (iso: string) => Date.parse(`${iso}T12:00:00Z`) / 1000;
  const accountSet = (extra: Partial<SimplefinAccountSet> = {}): SimplefinAccountSet => ({
    errlist: [],
    accounts: [
      {
        id: 'ACT-1', name: 'Card', org: { name: 'Northwind' }, currency: 'USD', balance: '-120.00', 'balance-date': noon('2026-09-18'),
        transactions: [
          { id: 'T1', posted: noon('2026-09-10'), amount: '-12.00', description: 'PHONE CO' },
          // A row the app can't read: the sync's own note, not the bank's word — never in the notice.
          { id: '', posted: noon('2026-09-11'), amount: 'x', description: 'BROKEN' },
        ],
      },
    ],
    ...extra,
  } as SimplefinAccountSet);
  const ATTENTION = { code: 'con.auth', msg: 'Connection to Northwind Card may need attention' };

  beforeEach(async () => {
    await backend.repos.createAccount({ name: 'Northwind Card', startingBalanceCents: 0, startingBalanceDate: '2026-09-01', simplefinId: 'ACT-1', createdAt: '' });
  });
  const answer = (set: SimplefinAccountSet) => {
    simplefinUpstream.handler = async () => Response.json(set);
  };
  const syncNow = () => backend.bankSync.syncLinkedAccounts('scheduled');

  test('the bank’s own warning shows (its words only, no code), on every sync that still says it; gone once a sync comes back without it', async () => {
    answer(accountSet({ errlist: [ATTENTION, ATTENTION] }));
    await syncNow();
    const calls = simplefinUpstream.calls.length;

    const [bank] = await only('bank');
    expect(bank).toMatchObject({ id: 'bank-warning', area: 'bank', section: 'bank' });
    expect(bank!.message).toBe(
      'Your bank connection says: “Connection to Northwind Card may need attention.” Sign in to SimpleFIN Bridge and reconnect that bank, then sync again.',
    );
    expect(bank!.message).not.toMatch(/malformed|BROKEN/);
    plain(bank!.message);
    // Reading it spent none of SimpleFIN's daily requests.
    expect(simplefinUpstream.calls).toHaveLength(calls);

    answer(accountSet());
    await syncNow();
    expect(await only('bank')).toEqual([]);
  });

  test('a sync from the Sync bank dialog records the bank’s warning too', async () => {
    answer(accountSet({ errors: ['You must reauthenticate'] } as Partial<SimplefinAccountSet>));
    await backend.bankSync.fetchPreview(new URLSearchParams());
    await backend.bankSync.syncFetched({ 'ACT-1': { kind: 'skip' } });
    expect((await only('bank'))[0]!.message).toContain('“You must reauthenticate.”');
  });

  test('a sync that failed shows SimpleFIN’s own sentence; one still running doesn’t hide the last answer', async () => {
    simplefinUpstream.handler = async () => new Response('', { status: 403 });
    await expect(syncNow()).rejects.toMatchObject({ code: 'access-revoked' });
    const [bank] = await only('bank');
    expect(bank).toMatchObject({ id: 'bank-error', section: 'bank' });
    expect(bank!.message).toMatch(/^The last bank sync didn’t work\. SimpleFIN denied access/);

    await backend.db.query(`INSERT INTO simplefin_sync_runs (trigger, status) VALUES ('scheduled', 'running')`);
    expect((await only('bank'))[0]!.id).toBe('bank-error');
  });

  test('not once the bank is disconnected', async () => {
    answer(accountSet({ errlist: [ATTENTION] }));
    await syncNow();
    backend.bankSync.disconnect();
    try {
      expect(await only('bank')).toEqual([]);
    } finally {
      updateEnvFile(backend.envPath, { SIMPLEFIN_ACCESS_URL: TEST_ACCESS_URL });
    }
  });

  test('runs from before the bank’s words were kept apart show nothing (their notes are not guessed at)', async () => {
    await backend.db.query(`INSERT INTO simplefin_sync_runs (trigger, status, finished_at, message) VALUES ('scheduled', 'ok', now(), 'Connection to Northwind Card may need attention')`);
    expect(await only('bank')).toEqual([]);
  });
});

describe('backup: none made for 3 days while the app was trying, or a Postgres server', () => {
  const DAY = 86_400_000;
  /** 1 Oct 2026, noon UTC: a fixed moment. */
  const NOW = Date.parse('2026-10-01T12:00:00Z');
  const folderWithDailyFrom = (daysAgo: number) => {
    const dir = mkdtempSync(join(tmpdir(), 'budget-attention-backups-'));
    const stamp = new Date(NOW - daysAgo * DAY).toISOString().slice(0, 19).replace(/:/g, '-');
    writeFileSync(join(dir, `daily-${stamp}.tar.gz`), 'invented');
    return dir;
  };
  /** The built-in database whose dump fails (a full disk), or works. */
  const builtIn = (dump: () => Promise<Uint8Array>) => ({ kind: 'pglite', dump }) as unknown as Db;
  const failing = builtIn(() => Promise.reject(new Error('no space left')));
  const backupProblems = async (backups: ReturnType<typeof createBackups>) =>
    (await createAttention({ ...backend, backups }).problems()).filter((problem) => problem.area === 'backup');

  test('the last daily backup is 4 days old and today’s failed: shown, pointing at Your data', async () => {
    const backups = createBackups({ db: failing, backupsDir: folderWithDailyFrom(4), now: () => NOW });
    // Just opened after days away: the app hasn't tried yet, so nothing is said.
    expect(await backupProblems(backups)).toEqual([]);
    await expect(backups.ensureDaily()).rejects.toThrow();
    const [backup] = await backupProblems(backups);
    expect(backup).toMatchObject({ id: 'backup-stale', area: 'backup', section: 'data' });
    expect(backup!.message).toBe('Automatic backups haven’t worked for 3 days or more. Save one now with Back up now in Your data.');
    plain(backup!.message);
  });

  test('2 days old, still within 3: nothing yet; a backup that works: nothing', async () => {
    const recent = createBackups({ db: failing, backupsDir: folderWithDailyFrom(2), now: () => NOW });
    await expect(recent.ensureDaily()).rejects.toThrow();
    expect(await backupProblems(recent)).toEqual([]);

    const working = createBackups({ db: builtIn(async () => new Uint8Array([1, 2, 3])), backupsDir: folderWithDailyFrom(10), now: () => NOW });
    expect(await working.ensureDaily()).toMatch(/^daily-/);
    expect(await backupProblems(working)).toEqual([]);
  });

  test('a Postgres server: the app can’t back it up, so it says so', async () => {
    const backups = createBackups({ db: { kind: 'postgres' } as unknown as Db, backupsDir: folderWithDailyFrom(0), now: () => NOW });
    const [backup] = await backupProblems(backups);
    expect(backup).toMatchObject({ id: 'backup-unsupported', section: 'data' });
    plain(backup!.message);
  });
});

test('the demo has no problems — even while the real data has some', async () => {
  simplefinUpstream.handler = async () => Response.json({ errlist: [{ code: 'con.auth', msg: 'Connection to Northwind Card may need attention' }], accounts: [] });
  await backend.bankSync.syncLinkedAccounts('scheduled');
  expect(await only('bank')).toHaveLength(1);

  const demoApp = createApp({ ...backend, ofx: createOfxImporter({ db: backend.db, repos: backend.repos }), appUrl: 'http://localhost:5173', demo: true });
  const demo = await demoApp.fetch(new Request('http://localhost/api/attention'));
  expect(await demo.json()).toEqual({ problems: [] });

  // And the demo household itself, as the app asks for it.
  const viaRouter = await fetch('/api/attention', { headers: { 'X-Budget-Dataset': 'demo' } });
  expect(await viaRouter.json()).toEqual({ problems: [] });
});

test('firstSentence keeps the first sentence and drops the rest (links, steps written for elsewhere)', () => {
  expect(firstSentence('Gmail didn’t accept the app password. Create a new one at https://example.test/ and paste it.')).toBe('Gmail didn’t accept the app password.');
  expect(firstSentence('No address to send to.')).toBe('No address to send to.');
  expect(firstSentence('No full stop')).toBe('No full stop');
});
