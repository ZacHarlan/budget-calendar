import { beforeEach, describe, expect, test } from 'vitest';
import type { SimplefinAccount, SimplefinAccountSet } from '../../src/types';
import {
  defaultSimplefinChoices,
  normalizeSimplefinTransactions,
  previewSimplefin,
  sanitizeBankText,
  simplefinAccountLabel,
  simplefinWarnings,
  syncSimplefinAccounts,
} from '../../server/simplefinSync';
import type { Repos } from '../../server/repos';
import { getTestBackend, resetTestBackend } from '../support/backend';
import { db } from '../support/testDb';

// Noon UTC is how SimpleFIN Bridge stamps `posted`: a date-only marker.
const noonUtc = (iso: string) => Date.parse(`${iso}T12:00:00Z`) / 1000;

function remoteAccount(overrides: Partial<SimplefinAccount> = {}): SimplefinAccount {
  return {
    id: 'ACT-1',
    name: 'Checking',
    currency: 'USD',
    balance: '1234.56',
    'balance-date': noonUtc('2026-09-18'),
    org: { name: 'My Bank' },
    transactions: [
      { id: 'T1', posted: noonUtc('2026-09-10'), amount: '-42.10', description: 'COFFEE  SHOP' },
      { id: 'T2', posted: noonUtc('2026-09-12'), amount: '2500.00', description: 'PAYROLL' },
      { id: 'T3', posted: 0, amount: '-9.99', description: 'PENDING THING', pending: true },
    ],
    ...overrides,
  };
}

const setOf = (...accounts: SimplefinAccount[]): SimplefinAccountSet => ({ errlist: [], accounts });
const newAccount = (name: string) => ({
  name,
  startingBalanceCents: 0,
  startingBalanceDate: '2026-09-01',
  createdAt: '2026-09-01T00:00:00.000Z',
});

let repos: Repos;
beforeEach(async () => {
  await resetTestBackend();
  ({ repos } = await getTestBackend());
});

describe('normalization', () => {
  test('amount strings become exact signed cents; pending rows are held back; bank extras are kept', () => {
    const account = remoteAccount();
    Object.assign(account.transactions![0]!, { payee: 'Coffee Shop', memo: '', mcc: '5814', junk: { a: 1 } });
    const { rows, skippedPending, problems } = normalizeSimplefinTransactions(account);
    expect(rows).toEqual([
      {
        simplefinTxId: 'T1', date: '2026-09-10', description: 'COFFEE SHOP', amountCents: -4210,
        bankMeta: { payee: 'Coffee Shop', mcc: '5814' },
      },
      { simplefinTxId: 'T2', date: '2026-09-12', description: 'PAYROLL', amountCents: 250_000 },
    ]);
    expect(skippedPending).toBe(1);
    expect(problems).toEqual([]);
  });

  test('malformed rows are reported, not imported', () => {
    const account = remoteAccount({
      transactions: [{ id: 'X', posted: noonUtc('2026-09-10'), amount: 'abc', description: 'bad' }],
    });
    const { rows, problems } = normalizeSimplefinTransactions(account);
    expect(rows).toEqual([]);
    expect(problems).toHaveLength(1);
  });

  test('bank text is sanitized and labels work for protocol v1 and v2', () => {
    expect(sanitizeBankText('  a\u0000b\n\tc  ')).toBe('a b c');
    expect(sanitizeBankText(undefined)).toBe('');
    expect(simplefinAccountLabel(setOf(), remoteAccount())).toBe('My Bank – Checking');
    const v2 = remoteAccount({ org: undefined, conn_id: 'C1' });
    expect(simplefinAccountLabel({ accounts: [v2], connections: [{ conn_id: 'C1', name: 'Credit Union' }] }, v2)).toBe(
      'Credit Union – Checking',
    );
  });

  test('warnings merge v1 strings and v2 errlist', () => {
    expect(
      simplefinWarnings({ accounts: [], errors: ['Reauth needed'], errlist: [{ code: 'con.auth', msg: 'Login failed' }] }),
    ).toEqual(['Reauth needed', 'Login failed']);
  });
});

describe('syncSimplefinAccounts', () => {
  test('creates a linked account anchored to the bank balance and imports posted rows', async () => {
    const set = setOf(remoteAccount());
    const result = await syncSimplefinAccounts(repos, set, await defaultSimplefinChoices(repos, set));

    expect(result.accounts).toEqual([
      { simplefinId: 'ACT-1', accountName: 'My Bank – Checking', imported: 2, skippedDuplicates: 0, skippedPending: 1 },
    ]);
    const [account] = await db.accounts.toArray();
    expect(account).toMatchObject({
      name: 'My Bank – Checking',
      simplefinId: 'ACT-1',
      startingBalanceCents: 123_456,
      startingBalanceDate: '2026-09-18',
    });
    const txs = await db.transactions.orderBy('date').toArray();
    expect(txs.map((t) => [t.date, t.amountCents, t.source, t.importHash, t.accountId])).toEqual([
      ['2026-09-10', -4210, 'simplefin', 'simplefin:T1', account!.id],
      ['2026-09-12', 250_000, 'simplefin', 'simplefin:T2', account!.id],
    ]);
  });

  test('re-syncing is idempotent, picks up only new rows, and re-anchors the balance', async () => {
    const first = setOf(remoteAccount());
    await syncSimplefinAccounts(repos, first, await defaultSimplefinChoices(repos, first));

    const second = setOf(
      remoteAccount({
        balance: '1200.00',
        'balance-date': noonUtc('2026-09-20'),
        transactions: [
          ...remoteAccount().transactions!,
          { id: 'T4', posted: noonUtc('2026-09-19'), amount: '-34.56', description: 'GAS' },
        ],
      }),
    );
    const choices = await defaultSimplefinChoices(repos, second);
    expect(choices['ACT-1']?.kind).toBe('link');
    const result = await syncSimplefinAccounts(repos, second, choices);

    expect(result.accounts[0]).toMatchObject({ imported: 1, skippedDuplicates: 2 });
    expect(await db.accounts.count()).toBe(1);
    expect(await db.transactions.count()).toBe(3);
    expect((await db.accounts.toArray())[0]).toMatchObject({ startingBalanceCents: 120_000, startingBalanceDate: '2026-09-20' });
  });

  test('REGRESSION: a card linked while paid off becomes a debt once the bank reports a balance owed', async () => {
    const paidOff = setOf(remoteAccount({ id: 'CARD', name: 'Rewards Card', balance: '0.00', transactions: [] }));
    await syncSimplefinAccounts(repos, paidOff, await defaultSimplefinChoices(repos, paidOff));
    expect((await db.accounts.toArray())[0]).toMatchObject({ kind: 'deposit', kindSource: 'inferred' });

    const used = setOf(remoteAccount({ id: 'CARD', name: 'Rewards Card', balance: '-750.00', 'balance-date': noonUtc('2026-09-20'), transactions: [] }));
    await syncSimplefinAccounts(repos, used, await defaultSimplefinChoices(repos, used));
    expect((await db.accounts.toArray())[0]).toMatchObject({ kind: 'debt', startingBalanceCents: -75_000 });
  });

  test('checking that was overdrawn when linked becomes a deposit account again', async () => {
    const overdrawn = setOf(remoteAccount({ balance: '-50.00', transactions: [] }));
    await syncSimplefinAccounts(repos, overdrawn, await defaultSimplefinChoices(repos, overdrawn));
    expect((await db.accounts.toArray())[0]).toMatchObject({ kind: 'debt' });

    const recovered = setOf(remoteAccount({ balance: '1200.00', 'balance-date': noonUtc('2026-09-20'), transactions: [] }));
    await syncSimplefinAccounts(repos, recovered, await defaultSimplefinChoices(repos, recovered));
    expect((await db.accounts.toArray())[0]).toMatchObject({ kind: 'deposit' });
  });

  /** Daily-ish history for an account: `count` rows ending the day before `lastDay`. */
  const history = (prefix: string, count: number, cents: string, lastDay = '2026-09-19') =>
    Array.from({ length: count }, (_, i) => ({
      id: `${prefix}${i}`,
      posted: noonUtc(new Date(Date.parse(`${lastDay}T12:00:00Z`) - (count - i) * 86_400_000).toISOString().slice(0, 10)),
      amount: cents,
      description: 'STORE',
    }));

  test('REGRESSION: checking that is overdrawn on sync day stays a deposit account', async () => {
    const healthy = setOf(remoteAccount({ balance: '1200.00', transactions: [] }));
    await syncSimplefinAccounts(repos, healthy, await defaultSimplefinChoices(repos, healthy));
    // Two months of it holding money, then a bad week: overdrawn today.
    const overdrawn = setOf(remoteAccount({ balance: '-50.00', 'balance-date': noonUtc('2026-09-20'), transactions: history('OD', 5, '-250.00') }));
    await syncSimplefinAccounts(repos, overdrawn, await defaultSimplefinChoices(repos, overdrawn));
    expect((await db.accounts.toArray())[0]).toMatchObject({ kind: 'deposit', kindSource: 'inferred', startingBalanceCents: -5_000 });
  });

  test('REGRESSION: a card holding a small refund credit stays a debt', async () => {
    const owing = setOf(remoteAccount({ id: 'CARD', name: 'Rewards Card', balance: '-800.00', transactions: [] }));
    await syncSimplefinAccounts(repos, owing, await defaultSimplefinChoices(repos, owing));
    const credit = setOf(remoteAccount({ id: 'CARD', name: 'Rewards Card', balance: '20.00', 'balance-date': noonUtc('2026-09-20'), transactions: history('PAY', 1, '820.00') }));
    await syncSimplefinAccounts(repos, credit, await defaultSimplefinChoices(repos, credit));
    expect((await db.accounts.toArray())[0]).toMatchObject({ kind: 'debt' });
  });

  test('a kind the user chose is never overridden by a sync', async () => {
    const first = setOf(remoteAccount({ balance: '100.00', transactions: [] }));
    await syncSimplefinAccounts(repos, first, await defaultSimplefinChoices(repos, first));
    const [account] = await db.accounts.toArray();
    await repos.updateAccount(account!.id!, { kind: 'deposit' });

    const negative = setOf(remoteAccount({ balance: '-300.00', 'balance-date': noonUtc('2026-09-20'), transactions: [] }));
    await syncSimplefinAccounts(repos, negative, await defaultSimplefinChoices(repos, negative));
    expect((await db.accounts.toArray())[0]).toMatchObject({ kind: 'deposit', kindSource: 'user' });
  });

  test('linking into an account with existing (manual or previously imported) history does not double it up', async () => {
    const accountId = await repos.createAccount(newAccount('Old Checking'));
    await repos.createTransaction({
      accountId,
      date: '2026-09-10',
      description: 'Coffee (entered earlier, different text)',
      amountCents: -4210,
      source: 'import',
      importHash: 'deadbeef',
      createdAt: '2026-09-11T00:00:00.000Z',
    });

    const set = setOf(remoteAccount());
    const choices = { 'ACT-1': { kind: 'link' as const, accountId } };
    const result = await syncSimplefinAccounts(repos, set, choices);
    expect(result.accounts[0]).toMatchObject({ accountName: 'Old Checking', imported: 1, skippedDuplicates: 1 });

    // …and stays stable on the next sync.
    const again = await syncSimplefinAccounts(repos, set, choices);
    expect(again.accounts[0]).toMatchObject({ imported: 0, skippedDuplicates: 2 });
    expect(await db.transactions.count()).toBe(2);
    expect((await db.accounts.get(accountId))?.simplefinId).toBe('ACT-1');
  });

  test('one existing row only absorbs one of two identical same-day bank rows', async () => {
    const accountId = await repos.createAccount(newAccount('Checking'));
    await repos.createTransaction({
      accountId, date: '2026-09-10', description: 'coffee', amountCents: -500, source: 'manual', createdAt: '',
    });
    const set = setOf(
      remoteAccount({
        transactions: [
          { id: 'A', posted: noonUtc('2026-09-10'), amount: '-5.00', description: 'COFFEE' },
          { id: 'B', posted: noonUtc('2026-09-10'), amount: '-5.00', description: 'COFFEE' },
        ],
      }),
    );
    const result = await syncSimplefinAccounts(repos, set, { 'ACT-1': { kind: 'link', accountId } });
    expect(result.accounts[0]).toMatchObject({ imported: 1, skippedDuplicates: 1 });
  });

  test('REGRESSION: a payment entered ahead of time is not doubled when the bank posts it a few days later', async () => {
    const accountId = await repos.createAccount(newAccount('Checking'));
    // Scheduled on the lender's website, typed in for the day it should leave the account.
    await repos.createTransaction({
      accountId, date: '2026-09-14', description: 'Northwind Card payoff', amountCents: -47_700, source: 'manual', createdAt: '',
    });
    await repos.createTransaction({
      accountId, date: '2026-09-01', description: 'gym', amountCents: -2_500, source: 'manual', createdAt: '',
    });
    const set = setOf(
      remoteAccount({
        transactions: [
          // The bank takes it two days late: the same payment, not a second one.
          { id: 'P1', posted: noonUtc('2026-09-16'), amount: '-477.00', description: 'ACH NORTHWIND CARD PYMT' },
          // Same amount again, far from the typed-in one: a real second payment.
          { id: 'P2', posted: noonUtc('2026-09-25'), amount: '-477.00', description: 'ACH NORTHWIND CARD PYMT' },
          // A week from the typed-in gym fee is next month's, not the same one.
          { id: 'G1', posted: noonUtc('2026-09-08'), amount: '-25.00', description: 'GYM' },
        ],
      }),
    );
    const choices = { 'ACT-1': { kind: 'link' as const, accountId } };
    expect((await syncSimplefinAccounts(repos, set, choices)).accounts[0]).toMatchObject({ imported: 2, skippedDuplicates: 1 });
    expect((await db.transactions.toArray()).map((tx) => [tx.date, tx.amountCents, tx.source]).sort()).toEqual([
      ['2026-09-01', -2_500, 'manual'],
      ['2026-09-08', -2_500, 'simplefin'],
      ['2026-09-14', -47_700, 'manual'],
      ['2026-09-25', -47_700, 'simplefin'],
    ]);
    // …and the next sync agrees.
    expect((await syncSimplefinAccounts(repos, set, choices)).accounts[0]).toMatchObject({ imported: 0, skippedDuplicates: 3 });
  });

  test('skipped accounts import nothing and the choice is remembered; un-skipping forgets it', async () => {
    const set = setOf(remoteAccount());
    const result = await syncSimplefinAccounts(repos, set, { 'ACT-1': { kind: 'skip' } });
    expect(result.accounts).toEqual([]);
    expect(await db.accounts.count()).toBe(0);
    expect((await repos.getSettings()).simplefinIgnoredIds).toEqual(['ACT-1']);
    expect((await previewSimplefin(repos, set)).accounts[0]).toMatchObject({
      label: 'My Bank – Checking',
      transactionCount: 3,
      defaultChoice: { kind: 'skip' },
    });

    await syncSimplefinAccounts(repos, set, { 'ACT-1': { kind: 'create' } });
    expect((await repos.getSettings()).simplefinIgnoredIds).toEqual([]);
  });

  test('moving a link to another account releases the old one', async () => {
    const set = setOf(remoteAccount());
    await syncSimplefinAccounts(repos, set, { 'ACT-1': { kind: 'create' } });
    const otherId = await repos.createAccount(newAccount('Other'));
    await syncSimplefinAccounts(repos, set, { 'ACT-1': { kind: 'link', accountId: otherId } });
    const linked = (await db.accounts.toArray()).filter((a) => a.simplefinId === 'ACT-1');
    expect(linked.map((a) => a.id)).toEqual([otherId]);
  });

  test('bank extras land in bank_meta for analysis', async () => {
    const account = remoteAccount();
    Object.assign(account.transactions![0]!, { payee: 'Coffee Shop', mcc: '5814' });
    await syncSimplefinAccounts(repos, setOf(account), { 'ACT-1': { kind: 'create' } });
    const { db: raw } = await getTestBackend();
    const { rows } = await raw.query(`SELECT bank_meta FROM transactions WHERE import_hash = 'simplefin:T1'`);
    expect(rows[0]).toEqual({ bank_meta: { payee: 'Coffee Shop', mcc: '5814' } });
  });
});
