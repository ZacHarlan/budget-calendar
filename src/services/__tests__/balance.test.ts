import { describe, expect, test } from 'vitest';
import type { Account, Occurrence, Transaction } from '../../types';
import { computeDailySummaries } from '../balance';

let nextId = 1;

function account(overrides: Partial<Account>): Account {
  return {
    id: nextId++,
    name: 'Checking',
    startingBalanceCents: 100_000, // $1,000.00
    startingBalanceDate: '2026-07-01',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function tx(accountId: number, date: string, amountCents: number): Transaction {
  return {
    id: nextId++,
    accountId,
    date,
    description: 'tx',
    amountCents,
    source: 'manual',
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function occ(accountId: number, date: string, amountCents: number): Occurrence {
  return {
    ruleId: 99,
    accountId,
    date,
    originalDate: date,
    description: 'occ',
    amountCents,
    isOverride: false,
  };
}

describe('computeDailySummaries — single account', () => {
  test('running balance accumulates transactions after the as-of date', () => {
    const a = account({ id: 1 });
    const summaries = computeDailySummaries({
      accounts: [a],
      transactions: [tx(1, '2026-07-02', -20_000), tx(1, '2026-07-04', 50_000)],
      occurrences: [],
      rangeStart: '2026-07-01',
      rangeEnd: '2026-07-05',
    });
    expect(summaries.get('2026-07-01')?.endBalanceCents).toBe(100_000);
    expect(summaries.get('2026-07-02')?.endBalanceCents).toBe(80_000);
    expect(summaries.get('2026-07-03')?.endBalanceCents).toBe(80_000);
    expect(summaries.get('2026-07-04')?.endBalanceCents).toBe(130_000);
    expect(summaries.get('2026-07-05')?.endBalanceCents).toBe(130_000);
  });

  test('each day starts with the previous day\'s end balance', () => {
    const a = account({ id: 1 });
    const summaries = computeDailySummaries({
      accounts: [a],
      transactions: [tx(1, '2026-07-02', -20_000), tx(1, '2026-07-04', 50_000)],
      occurrences: [],
      rangeStart: '2026-07-01',
      rangeEnd: '2026-07-05',
    });
    expect(summaries.get('2026-07-02')?.startBalanceCents).toBe(100_000); // dip day starts healthy
    expect(summaries.get('2026-07-02')?.endBalanceCents).toBe(80_000);
    expect(summaries.get('2026-07-03')?.startBalanceCents).toBe(80_000);
    expect(summaries.get('2026-07-04')?.startBalanceCents).toBe(80_000);
    expect(summaries.get('2026-07-05')?.startBalanceCents).toBe(130_000);
  });

  test('day net is the sum of that day only (credits − debits)', () => {
    const a = account({ id: 1 });
    const summaries = computeDailySummaries({
      accounts: [a],
      transactions: [tx(1, '2026-07-02', -1_500), tx(1, '2026-07-02', 4_000)],
      occurrences: [],
      rangeStart: '2026-07-01',
      rangeEnd: '2026-07-03',
    });
    expect(summaries.get('2026-07-02')?.netCents).toBe(2_500);
    expect(summaries.get('2026-07-01')?.netCents).toBe(0);
  });

  test('transactions on or before the as-of date are already in the starting balance', () => {
    const a = account({ id: 1, startingBalanceDate: '2026-07-10' });
    const summaries = computeDailySummaries({
      accounts: [a],
      transactions: [tx(1, '2026-07-10', -30_000)],
      occurrences: [],
      rangeStart: '2026-07-09',
      rangeEnd: '2026-07-12',
    });
    // The as-of balance already reflects the 07-10 debit; days after stay flat…
    expect(summaries.get('2026-07-11')?.endBalanceCents).toBe(100_000);
    expect(summaries.get('2026-07-12')?.endBalanceCents).toBe(100_000);
    // …and the day before backs it out (balance was higher before the debit).
    expect(summaries.get('2026-07-09')?.endBalanceCents).toBe(130_000);
  });

  test('balance can go negative', () => {
    const a = account({ id: 1, startingBalanceCents: 5_000 });
    const summaries = computeDailySummaries({
      accounts: [a],
      transactions: [tx(1, '2026-07-03', -12_000)],
      occurrences: [],
      rangeStart: '2026-07-01',
      rangeEnd: '2026-07-04',
    });
    expect(summaries.get('2026-07-03')?.endBalanceCents).toBe(-7_000);
  });
});

describe('computeDailySummaries — multiple accounts and projections', () => {
  test('"all combined" sums starting balances and events across accounts', () => {
    const a = account({ id: 1, startingBalanceCents: 100_000, startingBalanceDate: '2026-07-01' });
    const b = account({ id: 2, startingBalanceCents: 50_000, startingBalanceDate: '2026-07-01' });
    const summaries = computeDailySummaries({
      accounts: [a, b],
      transactions: [tx(1, '2026-07-02', -10_000), tx(2, '2026-07-02', 20_000)],
      occurrences: [],
      rangeStart: '2026-07-01',
      rangeEnd: '2026-07-03',
    });
    expect(summaries.get('2026-07-01')?.endBalanceCents).toBe(150_000);
    expect(summaries.get('2026-07-02')?.endBalanceCents).toBe(160_000);
    expect(summaries.get('2026-07-02')?.netCents).toBe(10_000);
  });

  test('projected recurring occurrences flow into the running balance', () => {
    const a = account({ id: 1, startingBalanceCents: 100_000, startingBalanceDate: '2026-07-01' });
    const summaries = computeDailySummaries({
      accounts: [a],
      transactions: [],
      occurrences: [occ(1, '2026-07-15', 245_000), occ(1, '2026-07-20', -80_000)],
      rangeStart: '2026-07-14',
      rangeEnd: '2026-07-21',
    });
    expect(summaries.get('2026-07-14')?.endBalanceCents).toBe(100_000);
    expect(summaries.get('2026-07-15')?.endBalanceCents).toBe(345_000);
    expect(summaries.get('2026-07-20')?.endBalanceCents).toBe(265_000);
  });

  test('transactions for accounts outside the filter are ignored', () => {
    const a = account({ id: 1 });
    const summaries = computeDailySummaries({
      accounts: [a],
      transactions: [tx(1, '2026-07-02', -10_000), tx(2, '2026-07-02', -99_000)],
      occurrences: [],
      rangeStart: '2026-07-01',
      rangeEnd: '2026-07-03',
    });
    expect(summaries.get('2026-07-02')?.endBalanceCents).toBe(90_000);
  });

  test('events before the visible range still shape the opening balance', () => {
    const a = account({ id: 1, startingBalanceDate: '2026-06-01' });
    const summaries = computeDailySummaries({
      accounts: [a],
      transactions: [tx(1, '2026-06-15', -25_000)],
      occurrences: [],
      rangeStart: '2026-07-01',
      rangeEnd: '2026-07-02',
    });
    expect(summaries.get('2026-07-01')?.endBalanceCents).toBe(75_000);
  });
});
