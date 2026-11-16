import { beforeEach, describe, expect, test } from 'vitest';
import { db } from '../support/testDb';
import { createAccount, deleteAccount, listAccounts, updateAccount } from '../../src/db/accountRepo';
import {
  createTransaction,
  listCategories,
  listTransactionsThrough,
} from '../../src/db/transactionRepo';
import { createRule, listExceptions, listRules, putException } from '../../src/db/recurringRepo';
import { getSettings, saveSettings } from '../../src/db/settingsRepo';
import { subscribeToDataChanges } from '../../src/db/changeBus';

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});

const now = () => new Date().toISOString();

async function seedAccount(name = 'Checking'): Promise<number> {
  return createAccount({
    name,
    startingBalanceCents: 50_000,
    startingBalanceDate: '2026-07-01',
    createdAt: now(),
  });
}

describe('account repository', () => {
  test('create and list round-trips', async () => {
    await seedAccount('B Account');
    await seedAccount('A Account');
    const accounts = await listAccounts();
    expect(accounts.map((a) => a.name)).toEqual(['A Account', 'B Account']); // ordered by name
  });

  test('updateAccount persists name / starting balance / as-of changes', async () => {
    const id = await seedAccount('Old Name');
    await updateAccount(id, {
      name: 'New Name',
      startingBalanceCents: -12_345,
      startingBalanceDate: '2026-05-01',
    });
    const accounts = await listAccounts();
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({
      name: 'New Name',
      startingBalanceCents: -12_345,
      startingBalanceDate: '2026-05-01',
    });
  });

  test('deleteAccount cascades to transactions, rules, and exceptions', async () => {
    const id = await seedAccount();
    await createTransaction({
      accountId: id,
      date: '2026-07-02',
      description: 'x',
      amountCents: -100,
      source: 'manual',
      createdAt: now(),
    });
    const ruleId = await createRule({
      accountId: id,
      description: 'rent',
      amountCents: -145_000,
      frequency: { kind: 'monthlyDay', day: 1 },
      startDate: '2026-01-01',
      createdAt: now(),
    });
    await putException({ ruleId, originalDate: '2026-08-01', kind: 'skip' });

    await deleteAccount(id);

    expect(await db.transactions.count()).toBe(0);
    expect(await listRules()).toEqual([]);
    expect(await listExceptions()).toEqual([]);
  });
});

describe('transaction repository', () => {
  test('listTransactionsThrough filters by date and account', async () => {
    const a = await seedAccount('A');
    const b = await seedAccount('B');
    for (const [accountId, date] of [
      [a, '2026-07-01'],
      [a, '2026-07-20'],
      [b, '2026-07-05'],
    ] as const) {
      await createTransaction({
        accountId,
        date,
        description: 'x',
        amountCents: -100,
        source: 'manual',
        createdAt: now(),
      });
    }
    const all = await listTransactionsThrough('2026-07-10');
    expect(all).toHaveLength(2);
    const onlyA = await listTransactionsThrough('2026-07-31', [a]);
    expect(onlyA).toHaveLength(2);
  });

  test('listCategories dedupes, trims, and sorts', async () => {
    const a = await seedAccount();
    for (const category of ['Utilities', ' Groceries ', 'Utilities', undefined]) {
      await createTransaction({
        accountId: a,
        date: '2026-07-01',
        description: 'x',
        amountCents: -100,
        category,
        source: 'manual',
        createdAt: now(),
      });
    }
    expect(await listCategories()).toEqual(['Groceries', 'Utilities']);
  });
});

describe('recurring repository', () => {
  test('putException upserts on (ruleId, originalDate)', async () => {
    const a = await seedAccount();
    const ruleId = await createRule({
      accountId: a,
      description: 'bill',
      amountCents: -1000,
      frequency: { kind: 'monthlyDay', day: 5 },
      startDate: '2026-01-01',
      createdAt: now(),
    });
    await putException({ ruleId, originalDate: '2026-08-05', kind: 'skip' });
    await putException({
      ruleId,
      originalDate: '2026-08-05',
      kind: 'override',
      override: { date: '2026-08-06', description: 'moved', amountCents: -1000 },
    });
    const exceptions = await listExceptions();
    expect(exceptions).toHaveLength(1);
    expect(exceptions[0]?.kind).toBe('override');
  });
});

describe('settings repository', () => {
  test('returns defaults, then persisted values', async () => {
    expect((await getSettings()).lowBalanceThresholdCents).toBe(10_000);
    await saveSettings({ lowBalanceThresholdCents: 25_000 });
    expect((await getSettings()).lowBalanceThresholdCents).toBe(25_000);
  });
});

describe('change bus', () => {
  test('mutations notify subscribers; unsubscribe stops notifications', async () => {
    let calls = 0;
    const unsubscribe = subscribeToDataChanges(() => {
      calls += 1;
    });
    await seedAccount();
    expect(calls).toBe(1);
    unsubscribe();
    await seedAccount('Another');
    expect(calls).toBe(1);
  });
});
