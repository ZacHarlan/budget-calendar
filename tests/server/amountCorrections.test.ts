import { beforeEach, describe, expect, test } from 'vitest';
import { getTestBackend, resetTestBackend, type TestBackend } from '../support/backend';

/**
 * One kind of bank text, two different things: a kids' card app takes a
 * $5.99 monthly fee and, under the very same description, the money loaded
 * onto the card. A correction for "every one like this" can't tell them
 * apart; one for "only this amount" can. Invented payee and amounts.
 */
const TEXT = 'WITHDRAWAL ACH KIDCARD TYPE: APP ID: PYMNT0001 CO: KIDCARD';
const FEE = -599;
const LOAD = -5_000;

let backend: TestBackend;
let account: number;

const add = (date: string, amountCents: number, category?: string) =>
  backend.repos.createTransaction({ accountId: account, date, description: TEXT, amountCents, source: 'simplefin', createdAt: '', ...(category && { category }) });
const effective = async () =>
  (await backend.repos.listTransactionsThrough('2026-12-31')).map((t) => [t.date, t.amountCents, t.effectiveCategory ?? null]);

beforeEach(async () => {
  await resetTestBackend();
  backend = await getTestBackend();
  account = await backend.repos.createAccount({ name: 'Northwind Checking', startingBalanceCents: 100_000, startingBalanceDate: '2026-01-01', createdAt: '' });
});

describe('a correction for only one amount of a kind of transaction', () => {
  test('files only that amount, now and for every one that arrives later', async () => {
    const fee = await add('2026-03-02', FEE);
    await add('2026-04-02', FEE);
    await add('2026-03-08', LOAD);

    expect(await backend.reports.correct(fee, 'KidCard', 'Subscriptions & Streaming', { sameAmount: true })).toEqual({ matchingTransactions: 2, updatedTransactions: 2 });
    expect(await effective()).toEqual([
      ['2026-03-02', FEE, 'Subscriptions & Streaming'],
      ['2026-03-08', LOAD, null],
      ['2026-04-02', FEE, 'Subscriptions & Streaming'],
    ]);

    // Later arrivals: by the bank sync's path, in bulk, and typed in.
    await backend.repos.insertBankTransactions([{ accountId: account, date: '2026-05-02', description: TEXT, amountCents: FEE, source: 'simplefin', createdAt: '' }]);
    await backend.repos.bulkCreateTransactions([{ accountId: account, date: '2026-06-02', description: TEXT, amountCents: FEE, source: 'simplefin', createdAt: '' }]);
    await add('2026-07-02', FEE);
    await add('2026-07-09', LOAD);
    const later = (await effective()).filter(([date]) => (date as string) >= '2026-05-01');
    expect(later).toEqual([
      ['2026-05-02', FEE, 'Subscriptions & Streaming'],
      ['2026-06-02', FEE, 'Subscriptions & Streaming'],
      ['2026-07-02', FEE, 'Subscriptions & Streaming'],
      ['2026-07-09', LOAD, null],
    ]);
  });

  test('"every one like this" then covers the other amounts and leaves that amount alone', async () => {
    const fee = await add('2026-03-02', FEE);
    const load = await add('2026-03-08', LOAD);
    await add('2026-04-08', -10_000);
    await backend.reports.correct(fee, 'KidCard', 'Subscriptions & Streaming', { sameAmount: true });

    // Only the two loads follow; the fee has its own rule.
    expect(await backend.reports.correct(load, 'KidCard', 'Transfers')).toEqual({ matchingTransactions: 2, updatedTransactions: 0 });
    expect(await effective()).toEqual([
      ['2026-03-02', FEE, 'Subscriptions & Streaming'],
      ['2026-03-08', LOAD, 'Transfers'],
      ['2026-04-08', -10_000, 'Transfers'],
    ]);
    // A new load of any size is a transfer; a new fee is still the fee.
    await add('2026-05-02', FEE);
    await add('2026-05-08', -2_500);
    expect((await effective()).slice(-2)).toEqual([
      ['2026-05-02', FEE, 'Subscriptions & Streaming'],
      ['2026-05-08', -2_500, 'Transfers'],
    ]);
  });

  test('"every one like this" from a row of that amount folds the amount back into the kind', async () => {
    const fee = await add('2026-03-02', FEE);
    await add('2026-03-08', LOAD);
    await backend.reports.correct(fee, 'KidCard', 'Subscriptions & Streaming', { sameAmount: true });

    expect(await backend.reports.correct(fee, 'KidCard', 'Transfers')).toEqual({ matchingTransactions: 2, updatedTransactions: 1 });
    expect((await effective()).map(([, , category]) => category)).toEqual(['Transfers', 'Transfers']);
    await add('2026-04-02', FEE);
    expect((await effective()).at(-1)).toEqual(['2026-04-02', FEE, 'Transfers']);
  });

  test('a category the user chose on one transaction is never overwritten', async () => {
    const fee = await add('2026-03-02', FEE);
    await add('2026-04-02', FEE, 'Gifts');
    expect(await backend.reports.correct(fee, 'KidCard', 'Subscriptions & Streaming', { sameAmount: true })).toEqual({ matchingTransactions: 2, updatedTransactions: 1 });
    expect((await effective()).map(([, , category]) => category)).toEqual(['Subscriptions & Streaming', 'Gifts']);
  });

  test('through the API: the choice is sent with the correction, and a missing transaction is refused', async () => {
    const fee = await add('2026-03-02', FEE);
    await add('2026-03-08', LOAD);
    const post = (body: unknown) =>
      backend.app.fetch(new Request('http://localhost/api/ai/corrections', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));

    const response = await post({ transactionId: fee, merchant: 'KidCard', category: 'Subscriptions & Streaming', sameAmount: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ matchingTransactions: 1, updatedTransactions: 1 });
    expect((await effective()).map(([, , category]) => category)).toEqual(['Subscriptions & Streaming', null]);
    expect((await post({ transactionId: fee, merchant: 'KidCard', category: 'Transfers', sameAmount: 'yes' })).status).toBe(400);
    expect((await post({ transactionId: 99_999, merchant: 'KidCard', category: 'Transfers', sameAmount: true })).status).toBe(404);
  });
});
