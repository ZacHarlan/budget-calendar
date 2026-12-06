import { readdirSync } from 'node:fs';
import { beforeEach, describe, expect, test } from 'vitest';
import { migrate } from '../../server/db/migrate';
import type { LegacyDump } from '../../src/types';
import { getTestBackend, resetTestBackend } from '../support/backend';
import { db } from '../support/testDb';

beforeEach(resetTestBackend);

async function call(path: string, init: RequestInit & { json?: unknown } = {}, origin = 'http://localhost') {
  const { app } = await getTestBackend();
  const { json, ...rest } = init;
  const response = await app.fetch(
    new Request(`${origin}${path}`, {
      ...rest,
      ...(json !== undefined && { method: 'POST', body: JSON.stringify(json), headers: { 'Content-Type': 'application/json', ...rest.headers } }),
    }),
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const rpc = (method: string, ...args: unknown[]) => call(`/api/rpc/${method}`, { json: { args } });
const validAccount = { name: 'Checking', startingBalanceCents: 50_000, startingBalanceDate: '2026-07-01', createdAt: '2026-07-01T00:00:00.000Z' };

describe('API guards', () => {
  test('status (for agent-status.sh) gives the database kind and counts only', async () => {
    const { status, body } = await call('/api/status');
    expect(status).toBe(200);
    expect(body).toEqual({ database: 'pglite', accounts: expect.any(Number), transactions: expect.any(Number), rules: expect.any(Number), lastSync: null });
  });

  test('health check reaches the database', async () => {
    expect(await call('/api/health')).toEqual({ status: 200, body: { ok: true } });
  });

  test('refuses non-local hosts (DNS rebinding) and cross-site browsers', async () => {
    expect((await call('/api/health', {}, 'http://evil.example')).status).toBe(403);
    expect((await call('/api/health', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403);
    expect((await call('/api/health', { headers: { 'Sec-Fetch-Site': 'same-origin' } })).status).toBe(200);
  });

  test('only RepoApi methods are callable', async () => {
    expect((await rpc('dropEverything')).status).toBe(404);
    expect((await rpc('constructor')).status).toBe(404);
    expect((await rpc('listTransactionsForAccount', 1)).status).toBe(404); // server-internal, not exposed
  });
});

describe('RPC validation upholds the domain invariants', () => {
  test.each([
    ['float cents', { ...validAccount, startingBalanceCents: 10.5 }],
    ['Date-ish string instead of YYYY-MM-DD', { ...validAccount, startingBalanceDate: '2026-07-01T00:00:00.000Z' }],
    ['impossible calendar date', { ...validAccount, startingBalanceDate: '2026-02-30' }],
    ['blank name', { ...validAccount, name: '   ' }],
  ])('rejects %s', async (_label, account) => {
    const { status, body } = await rpc('createAccount', account);
    expect(status).toBe(400);
    expect(body.code).toBe('invalid-request');
    // People get a sentence with something to do — never zod's words or a field path like args.0.name.
    expect(body.message).toBe('Something in that couldn’t be used. Check what you entered and try again.');
    expect(await db.accounts.count()).toBe(0);
  });

  test('a transaction for a missing account is a conflict, not a 500', async () => {
    const { status } = await rpc('createTransaction', {
      accountId: 999, date: '2026-07-01', description: 'x', amountCents: -1, source: 'manual',
    });
    expect(status).toBe(409);
  });

  test('null on the wire clears an optional field; absent keys are left alone', async () => {
    const accountId = (await rpc('createAccount', validAccount)).body.result as number;
    const txId = (
      await rpc('createTransaction', {
        accountId, date: '2026-07-02', description: 'Lunch', amountCents: -1200, category: 'Food', source: 'manual',
      })
    ).body.result as number;

    await rpc('updateTransaction', txId, { description: 'Late lunch' });
    expect(await db.transactions.get(txId)).toMatchObject({ description: 'Late lunch', category: 'Food' });

    await rpc('updateTransaction', txId, { category: null });
    expect(await db.transactions.get(txId)).not.toHaveProperty('category');
  });

  test('settings keep the remembered account filter (all, or some accounts), and reject a bogus one', async () => {
    await rpc('saveSettings', { lowBalanceThresholdCents: 5_000, defaultAccountFilter: [1, 3] });
    expect((await rpc('getSettings')).body.result).toEqual({ lowBalanceThresholdCents: 5_000, defaultAccountFilter: [1, 3] });
    await rpc('saveSettings', { lowBalanceThresholdCents: 5_000, defaultAccountFilter: 'all' });
    expect((await rpc('getSettings')).body.result).toMatchObject({ defaultAccountFilter: 'all' });
    for (const bogus of ['everything', [], [0], 3]) {
      expect((await rpc('saveSettings', { lowBalanceThresholdCents: 5_000, defaultAccountFilter: bogus })).status).toBe(400);
    }
  });

  test('dates and cents round-trip exactly (no Date objects, no floats, no bigint strings)', async () => {
    const accountId = (await rpc('createAccount', { ...validAccount, startingBalanceCents: 9_007_199_254_740 })).body.result as number;
    await rpc('createTransaction', { accountId, date: '2026-03-08', description: 'DST day', amountCents: -123_456, source: 'manual' });
    const { body } = await rpc('listTransactionsThrough', '2026-12-31');
    expect(body.result).toMatchObject([{ date: '2026-03-08', amountCents: -123_456, accountId }]);
    const accounts = (await rpc('listAccounts')).body.result as { startingBalanceCents: number; createdAt: string }[];
    expect(accounts[0]).toMatchObject({ startingBalanceCents: 9_007_199_254_740, createdAt: '2026-07-01T00:00:00.000Z' });
  });
});

describe('account kind', () => {
  test('is inferred from the balance the bank reports, and can be corrected', async () => {
    const checking = (await rpc('createAccount', validAccount)).body.result as number;
    const card = (await rpc('createAccount', { ...validAccount, name: 'Card', startingBalanceCents: -1_200_000 })).body.result as number;
    const overdrawn = (await rpc('createAccount', { ...validAccount, name: 'Overdrawn', startingBalanceCents: -500, kind: 'deposit' })).body.result as number;

    const kinds = Object.fromEntries(((await rpc('listAccounts')).body.result as { id: number; kind: string }[]).map((a) => [a.id, a.kind]));
    expect(kinds).toEqual({ [checking]: 'deposit', [card]: 'debt', [overdrawn]: 'deposit' });

    await rpc('updateAccount', card, { kind: 'deposit' });
    expect(((await rpc('listAccounts')).body.result as { id: number; kind: string }[]).find((a) => a.id === card)?.kind).toBe('deposit');
    expect((await rpc('updateAccount', card, { kind: 'savings' })).status).toBe(400);
  });

  const accountById = async (id: number) => ((await rpc('listAccounts')).body.result as Record<string, unknown>[]).find((a) => a.id === id)!;

  test('a kind the app inferred says so; a kind the user chose is marked as theirs', async () => {
    const card = (await rpc('createAccount', { ...validAccount, name: 'Card', startingBalanceCents: -100_000 })).body.result as number;
    expect(await accountById(card)).toMatchObject({ kind: 'debt', kindSource: 'inferred' });
    await rpc('updateAccount', card, { kind: 'deposit' });
    expect(await accountById(card)).toMatchObject({ kind: 'deposit', kindSource: 'user' });
    const chosen = (await rpc('createAccount', { ...validAccount, name: 'Loan', kind: 'debt' })).body.result as number;
    expect(await accountById(chosen)).toMatchObject({ kind: 'debt', kindSource: 'user' });
  });

  test('REGRESSION: clearing the kind (null) returns it to automatic instead of failing', async () => {
    const card = (await rpc('createAccount', { ...validAccount, name: 'Card', startingBalanceCents: -100_000 })).body.result as number;
    await rpc('updateAccount', card, { kind: 'deposit' });
    const cleared = await rpc('updateAccount', card, { kind: null });
    expect(cleared.status).toBe(200);
    expect(await accountById(card)).toMatchObject({ kind: 'debt', kindSource: 'inferred' });
  });

  test('REGRESSION: clearing the kind of an account at $0 keeps its kind (zero says nothing)', async () => {
    const card = (await rpc('createAccount', { ...validAccount, name: 'Card', startingBalanceCents: -50_000 })).body.result as number;
    await rpc('updateAccount', card, { startingBalanceCents: 0 }); // paid off
    await rpc('updateAccount', card, { kind: null });
    expect(await accountById(card)).toMatchObject({ kind: 'debt', kindSource: 'inferred' });
  });

  test('REGRESSION: a rate and a minimum given when the account is created are kept', async () => {
    const loan = (await rpc('createAccount', { ...validAccount, name: 'Loan', startingBalanceCents: -1_500_000, aprBps: 649, minimumPaymentCents: 52_500 })).body.result as number;
    expect(await accountById(loan)).toMatchObject({ aprBps: 649, minimumPaymentCents: 52_500 });
  });
});

describe('debt terms', () => {
  test('a rate and a minimum round-trip, and nonsense is refused', async () => {
    const card = (await rpc('createAccount', { ...validAccount, name: 'Card', startingBalanceCents: -100_000 })).body.result as number;
    await rpc('updateAccount', card, { aprBps: 2_999, minimumPaymentCents: 35_000 });
    expect(((await rpc('listAccounts')).body.result as Record<string, unknown>[]).find((a) => a.id === card)).toMatchObject({ aprBps: 2_999, minimumPaymentCents: 35_000 });

    for (const bad of [{ aprBps: 10_001 }, { aprBps: -1 }, { aprBps: 12.5 }, { minimumPaymentCents: -1 }]) {
      expect((await rpc('updateAccount', card, bad)).status, JSON.stringify(bad)).toBe(400);
    }
    // null clears them, returning the planner to its estimates.
    await rpc('updateAccount', card, { aprBps: null, minimumPaymentCents: null });
    const cleared = ((await rpc('listAccounts')).body.result as Record<string, unknown>[]).find((a) => a.id === card)!;
    expect(cleared).not.toHaveProperty('aprBps');
    expect(cleared).not.toHaveProperty('minimumPaymentCents');
  });
});

describe('occasions', () => {
  test('a rule marked as an occasion keeps the mark; nothing else is a valid mark', async () => {
    const account = await rpc('createAccount', validAccount);
    const occasion = {
      accountId: account.body.result,
      description: 'Anniversary',
      amountCents: -30_000,
      frequency: { kind: 'everyNMonths', months: 12, day: 15 },
      startDate: '2026-10-15',
      purpose: 'occasion',
      createdAt: '2026-09-25T00:00:00.000Z',
    };
    const created = await rpc('createRule', occasion);
    expect(created.status).toBe(200);
    expect((await rpc('listRules')).body.result).toEqual([expect.objectContaining({ description: 'Anniversary', purpose: 'occasion' })]);
    // A plain bill has no mark at all.
    await rpc('createRule', { ...occasion, description: 'Rent', purpose: undefined });
    expect(((await rpc('listRules')).body.result as { description: string; purpose?: string }[]).find((rule) => rule.description === 'Rent')).not.toHaveProperty('purpose');
    expect((await rpc('createRule', { ...occasion, purpose: 'bill' })).status).toBe(400);
  });
});

describe('migrations', () => {
  test('are recorded and never re-run', async () => {
    const { db: raw } = await getTestBackend();
    expect(await migrate(raw)).toEqual([]);
    const { rows } = await raw.query('SELECT name FROM schema_migrations ORDER BY name');
    // Every migration file on disk, applied exactly once, in order (no hard-coded list to go stale).
    const files = readdirSync(new URL('../../server/migrations', import.meta.url)).filter((f) => f.endsWith('.sql')).sort();
    expect(files.length).toBeGreaterThanOrEqual(3);
    expect(rows).toEqual(files.map((name) => ({ name })));
  });
});

describe('importLegacyData (one-time move from IndexedDB)', () => {
  const dump: LegacyDump = {
    accounts: [{ id: 7, name: 'Old Checking', startingBalanceCents: 1_000, startingBalanceDate: '2026-01-01', createdAt: '2026-01-01T00:00:00.000Z' }],
    transactions: [
      { id: 40, accountId: 7, date: '2026-01-05', description: 'Rent', amountCents: -90_000, source: 'import', importHash: 'abc', createdAt: '2026-01-06T00:00:00.000Z' },
      { id: 41, accountId: 999, date: '2026-01-05', description: 'Orphan', amountCents: -1, source: 'manual', createdAt: '2026-01-06T00:00:00.000Z' },
    ],
    recurringRules: [
      { id: 3, accountId: 7, description: 'Paycheck', amountCents: 200_000, frequency: { kind: 'semimonthly', days: [1, 15] }, startDate: '2026-01-01', createdAt: '2026-01-01T00:00:00.000Z' },
    ],
    recurringExceptions: [{ id: 1, ruleId: 3, originalDate: '2026-02-01', kind: 'skip' }],
    settings: { lowBalanceThresholdCents: 25_000 },
  };

  test('into an empty database: ids are preserved, orphans dropped, sequences advanced', async () => {
    const { status, body } = await rpc('importLegacyData', dump);
    expect(status).toBe(200);
    expect(body.result).toEqual({ accounts: 1, transactions: 1, recurringRules: 1, recurringExceptions: 1 });

    expect(await db.accounts.get(7)).toMatchObject({ name: 'Old Checking' });
    expect(await db.transactions.get(40)).toMatchObject({ accountId: 7, importHash: 'abc' });
    expect((await db.recurringRules.get(3))?.frequency).toEqual({ kind: 'semimonthly', days: [1, 15] });
    expect(await db.recurringExceptions.toArray()).toMatchObject([{ ruleId: 3, originalDate: '2026-02-01', kind: 'skip' }]);
    expect(((await rpc('getSettings')).body.result as { lowBalanceThresholdCents: number }).lowBalanceThresholdCents).toBe(25_000);

    const nextId = (await rpc('createAccount', validAccount)).body.result;
    expect(nextId).toBe(8);
  });

  test('a second import is refused and changes nothing', async () => {
    await rpc('importLegacyData', dump);
    const { status } = await rpc('importLegacyData', dump);
    expect(status).toBe(409);
    expect(await db.accounts.count()).toBe(1);
  });

  test('into a non-empty database: fresh ids, references remapped', async () => {
    await rpc('createAccount', validAccount); // takes id 1
    await rpc('importLegacyData', dump);
    const imported = (await db.accounts.toArray()).find((a) => a.name === 'Old Checking')!;
    expect(imported.id).not.toBe(7);
    expect((await db.transactions.toArray())[0]).toMatchObject({ accountId: imported.id });
    expect((await db.recurringRules.toArray())[0]).toMatchObject({ accountId: imported.id });
  });

  test('is atomic: a failure part-way leaves the database untouched', async () => {
    const broken = { ...dump, recurringRules: [{ ...dump.recurringRules[0]!, frequency: { kind: 'nope' } }] };
    expect((await rpc('importLegacyData', broken)).status).toBe(400);
    expect(await db.accounts.count()).toBe(0);
  });
});
