import { beforeEach, describe, expect, test } from 'vitest';
import type { AiClient, AiToolRequest } from '../../server/ai/client';
import { AiError } from '../../server/ai/client';
import { categorizeUnseen } from '../../server/ai/categorizeUnseen';
import { aiClock, fakeAi, getTestBackend, resetTestBackend, simplefinUpstream, type TestBackend } from '../support/backend';

/** A "model" that names everything and records exactly which shapes it was asked about. */
function recordingAi(options: { fail?: boolean; failOnCall?: number; delayMs?: number } = {}) {
  const asked: string[] = [];
  let calls = 0;
  const client: AiClient = {
    model: 'anthropic.claude-opus-5',
    async callTool<T>(request: AiToolRequest<T>) {
      calls += 1;
      if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      if (options.fail || calls === options.failOnCall) throw new AiError('rate-limit', 'Bedrock rate limit reached — wait a minute and run the analysis again.');
      const items = JSON.parse(request.user.slice(request.user.indexOf('['))) as { key: string }[];
      asked.push(...items.map((item) => item.key));
      return {
        data: request.schema.parse({ items: items.map(({ key }) => ({ key, merchant: 'Somewhere', category: 'Shopping', confidence: 0.9 })) }),
        usage: { inputTokens: 100, outputTokens: 50, requests: 1 },
      };
    },
  };
  return { client, asked };
}

let backend: TestBackend;
let accountId: number;
beforeEach(async () => {
  await resetTestBackend();
  backend = await getTestBackend();
  accountId = await backend.repos.createAccount({ name: 'Checking', startingBalanceCents: 0, startingBalanceDate: '2026-09-01', createdAt: '' });
});

const row = (description: string, amountCents = -1_000) => ({ description, amount_cents: amountCents });

describe('categorizeUnseen', () => {
  test('asks about each unseen shape once, most frequent first, and never again', async () => {
    const { client, asked } = recordingAi();
    const rows = [row('DEBIT CARD RARE PLACE 1 KS'), row('DEBIT CARD COMMON 11 KS'), row('DEBIT CARD COMMON 22 KS'), row('DEBIT CARD COMMON 33 KS')];
    expect(await categorizeUnseen(backend.db, client, rows)).toMatchObject({ newlyCategorized: 2, deferred: 0 });
    expect(asked).toEqual(['DEBIT CARD COMMON ## KS', 'DEBIT CARD RARE PLACE # KS']);

    expect(await categorizeUnseen(backend.db, client, rows)).toMatchObject({ newlyCategorized: 0, usage: { requests: 0 } });
    expect(asked).toHaveLength(2); // no second request
  });

  test('a cap leaves the rest for next time, and says how many', async () => {
    const { client } = recordingAi();
    const rows = ['ALPHA', 'BRAVO', 'CHARLIE', 'DELTA'].map((name) => row(`DEBIT CARD ${name} KS`));
    expect(await categorizeUnseen(backend.db, client, rows, { maxShapes: 3 })).toMatchObject({ newlyCategorized: 3, deferred: 1 });
    expect(await categorizeUnseen(backend.db, client, rows, { maxShapes: 3 })).toMatchObject({ newlyCategorized: 1, deferred: 0 });
  });

  /** Shapes the key masks apart: letters, not digits (digits are masked). */
  const shapes = (count: number) => Array.from({ length: count }, (_, i) => row(`DEBIT CARD SHOP ${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))} KS`));

  test('REGRESSION: a failing later batch keeps what the earlier batches learned (already paid for)', async () => {
    const { client, asked } = recordingAi({ failOnCall: 2 });
    const outcome = await categorizeUnseen(backend.db, client, shapes(130));
    expect(outcome).toMatchObject({ newlyCategorized: 120, usage: { requests: 1 } });
    expect(outcome.failure).toBeInstanceOf(AiError);
    const { rows } = await backend.db.query<{ n: number }>('SELECT count(*)::integer AS n FROM ai_description_categories');
    expect(rows[0]!.n).toBe(120);
    // The next run asks only about the ten that were not answered.
    asked.length = 0;
    expect(await categorizeUnseen(backend.db, recordingAi().client, shapes(130))).toMatchObject({ newlyCategorized: 10 });
  });

  test("what a sync just brought in is asked about first, even when older shapes are more common", async () => {
    const { client, asked } = recordingAi();
    const old = [row('DEBIT CARD OLD PLACE KS'), row('DEBIT CARD OLD PLACE KS'), row('DEBIT CARD OLD PLACE KS')];
    const fresh = row('DEBIT CARD BRAND NEW KS');
    await categorizeUnseen(backend.db, client, [...old, fresh], { maxShapes: 1, priority: ['DEBIT CARD BRAND NEW KS'] });
    expect(asked).toEqual(['DEBIT CARD BRAND NEW KS']);
  });
});

describe('autoCategorize', () => {
  test('does nothing without Bedrock configured', async () => {
    expect(await backend.reports.autoCategorize()).toEqual({ status: 'skipped', reason: 'not-configured' });
  });

  test('a model failure is reported with what it cost, never thrown', async () => {
    fakeAi.client = recordingAi({ fail: true }).client;
    await backend.repos.bulkCreateTransactions([{ accountId, date: '2026-09-10', description: 'DEBIT CARD X 1 KS', amountCents: -100, source: 'manual', createdAt: '' }]);
    expect(await backend.reports.autoCategorize()).toMatchObject({
      status: 'error',
      message: expect.stringContaining('rate limit'),
      newlyCategorized: 0,
      usage: { requests: 0 },
    });
  });

  test('after a failure it waits an hour before paying to try again', async () => {
    const failing = recordingAi({ fail: true });
    fakeAi.client = failing.client;
    await backend.repos.bulkCreateTransactions([{ accountId, date: '2026-09-10', description: 'DEBIT CARD X 1 KS', amountCents: -100, source: 'manual', createdAt: '' }]);
    const start = Date.now();
    aiClock.now = () => start;
    expect(await backend.reports.autoCategorize()).toMatchObject({ status: 'error' });
    const working = recordingAi();
    fakeAi.client = working.client;
    aiClock.now = () => start + 30 * 60_000;
    expect(await backend.reports.autoCategorize()).toEqual({ status: 'skipped', reason: 'backing-off' });
    expect(working.asked).toEqual([]);
    aiClock.now = () => start + 61 * 60_000;
    expect(await backend.reports.autoCategorize()).toMatchObject({ status: 'ok', newlyCategorized: 1 });
  });

  test('a sync is capped at 240 new shapes (two requests)', async () => {
    const { client, asked } = recordingAi();
    fakeAi.client = client;
    const names = Array.from({ length: 250 }, (_, i) => `DEBIT CARD SHOP ${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))} KS`);
    await backend.repos.bulkCreateTransactions(names.map((description) => ({ accountId, date: '2026-09-10', description, amountCents: -100, source: 'manual' as const, createdAt: '' })));
    expect(await backend.reports.autoCategorize()).toMatchObject({ status: 'ok', newlyCategorized: 240, deferred: 10, usage: { requests: 2 } });
    expect(asked).toHaveLength(240);
  });

  test('a report run and a sync arriving together ask about each new shape only once', async () => {
    const { client, asked } = recordingAi({ delayMs: 20 });
    fakeAi.client = client;
    await backend.repos.bulkCreateTransactions(
      ['ONE', 'TWO', 'THREE'].map((name) => ({ accountId, date: '2026-09-10', description: `DEBIT CARD ${name} 1 KS`, amountCents: -100, source: 'manual' as const, createdAt: '' })),
    );
    await Promise.all([backend.reports.start('2026-09-01', '2026-09-30'), backend.reports.autoCategorize()]);
    await backend.reports.whenIdle();
    const shapes = asked.filter((key) => key.startsWith('DEBIT CARD'));
    expect(new Set(shapes).size).toBe(shapes.length);
    expect(shapes).toHaveLength(3);
  });
});

describe('categorizing on sync', () => {
  const accountSet = {
    errlist: [],
    accounts: [
      {
        id: 'ACT-1', name: 'Checking', org: { name: 'Bank' }, balance: '100.00', 'balance-date': Date.parse('2026-09-18T12:00:00Z') / 1000,
        transactions: [{ id: 'T1', posted: Date.parse('2026-09-10T12:00:00Z') / 1000, amount: '-12.34', description: 'DEBIT CARD NEWSHOP 1234 ELMORE KS' }],
      },
    ],
  };

  beforeEach(() => {
    simplefinUpstream.handler = async () => Response.json(accountSet);
  });

  test('REGRESSION: a manual sync returns without waiting for the model, then categorizes in the background', async () => {
    const { client, asked } = recordingAi({ delayMs: 50 });
    fakeAi.client = client;
    await backend.bankSync.fetchPreview(new URLSearchParams());
    const result = await backend.bankSync.syncFetched({ 'ACT-1': { kind: 'create' } });
    expect(result).toMatchObject({ categorizing: true, accounts: [expect.objectContaining({ imported: 1 })] });
    expect(asked).toEqual([]); // not yet
    expect(await backend.bankSync.status()).toMatchObject({ categorizing: true });

    await backend.bankSync.whenIdle();
    expect(asked).toEqual(['DEBIT CARD NEWSHOP ## ELMORE KS']);
    const status = await backend.bankSync.status();
    expect(status.categorizing).toBe(false);
    expect(status.lastRun?.message).toMatch(/Categorized 1 new kinds/);
  });

  test('a scheduled sync waits for it, so the morning email sees the categories', async () => {
    const { client, asked } = recordingAi({ delayMs: 20 });
    await backend.bankSync.fetchPreview(new URLSearchParams());
    await backend.bankSync.syncFetched({ 'ACT-1': { kind: 'create' } }); // links the account (no AI yet)
    await backend.bankSync.whenIdle();
    fakeAi.client = client;
    simplefinUpstream.handler = async () =>
      Response.json({
        ...accountSet,
        accounts: [{ ...accountSet.accounts[0]!, transactions: [{ id: 'T2', posted: Date.parse('2026-09-12T12:00:00Z') / 1000, amount: '-5.00', description: 'DEBIT CARD OTHERSHOP 99 ELMORE KS' }] }],
      });
    await backend.bankSync.syncLinkedAccounts();
    // Done before the sync returned (no waiting on the background) — this sync's own shape first,
    // then the one the first sync left uncategorized.
    expect(asked).toEqual(['DEBIT CARD OTHERSHOP ## ELMORE KS', 'DEBIT CARD NEWSHOP ## ELMORE KS']);
  });

  test('switched off in Settings, a sync asks the model nothing', async () => {
    const { client, asked } = recordingAi();
    fakeAi.client = client;
    await backend.repos.saveSettings({ lowBalanceThresholdCents: 10_000, autoCategorize: false });
    await backend.bankSync.fetchPreview(new URLSearchParams());
    const result = await backend.bankSync.syncFetched({ 'ACT-1': { kind: 'create' } });
    // REGRESSION: and the dialog is not told that categorizing is under way.
    expect(result.categorizing).toBeUndefined();
    await backend.bankSync.whenIdle();
    expect(asked).toEqual([]);
    expect((await backend.bankSync.status()).lastRun?.message ?? '').not.toMatch(/ategoriz/);
  });

  test('REGRESSION: without Bedrock configured, a sync does not claim to be categorizing', async () => {
    await backend.bankSync.fetchPreview(new URLSearchParams());
    const result = await backend.bankSync.syncFetched({ 'ACT-1': { kind: 'create' } });
    expect(result.categorizing).toBeUndefined();
    expect((await backend.bankSync.status()).categorizing).toBe(false);
  });

  test('a model failure never fails the sync', async () => {
    fakeAi.client = recordingAi({ fail: true }).client;
    await backend.bankSync.fetchPreview(new URLSearchParams());
    const result = await backend.bankSync.syncFetched({ 'ACT-1': { kind: 'create' } });
    expect(result.accounts[0]).toMatchObject({ imported: 1 });
    await backend.bankSync.whenIdle();
    const { lastRun } = await backend.bankSync.status();
    expect(lastRun).toMatchObject({ status: 'ok', imported: 1 });
    expect(lastRun?.message).toMatch(/Categorizing new transactions failed/);
  });

  test('a sync that brings in nothing asks nothing', async () => {
    const { client, asked } = recordingAi();
    await backend.bankSync.fetchPreview(new URLSearchParams());
    await backend.bankSync.syncFetched({ 'ACT-1': { kind: 'create' } }); // no AI yet
    await backend.bankSync.whenIdle();
    fakeAi.client = client;
    await backend.bankSync.fetchPreview(new URLSearchParams());
    const result = await backend.bankSync.syncFetched({ 'ACT-1': { kind: 'link', accountId: (await backend.repos.listAccounts()).find((a) => a.simplefinId === 'ACT-1')!.id! } });
    expect(result.categorizing).toBeUndefined();
    await backend.bankSync.whenIdle();
    expect(asked).toEqual([]);
  });
});
