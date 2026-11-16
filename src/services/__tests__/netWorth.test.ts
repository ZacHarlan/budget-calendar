import { describe, expect, test } from 'vitest';
import type { Account, EnrichedTransaction } from '../../types';
import { addDaysISO } from '../dateUtils';
import { buildNetWorth, netWorthChange } from '../netWorth';

const TODAY = '2026-09-24';
const account = (id: number, name: string, balance: number, kind?: Account['kind']): Account => ({
  id, name, startingBalanceCents: balance, startingBalanceDate: TODAY, createdAt: '', ...(kind && { kind }),
});
let nextId = 1;
const tx = (accountId: number, date: string, amountCents: number): EnrichedTransaction => ({
  id: nextId++, accountId, date, description: 'ROW', amountCents, source: 'simplefin', createdAt: '', merchant: 'Row', effectiveCategory: 'Other', categoryFromAi: false,
});

describe('buildNetWorth', () => {
  // Today: checking $3,000, savings $10,000, a card owing $4,000.
  const accounts = [account(1, 'Checking', 300_000), account(3, 'Card', -400_000, 'debt'), account(2, 'Savings', 1_000_000)];
  const history = [
    // Checking: +$500 in July, +$500 in August, +$1,000 in September → $1,000 at the end of June.
    tx(1, '2026-06-20', 100_000), tx(1, '2026-07-10', 50_000), tx(1, '2026-08-10', 50_000), tx(1, '2026-09-10', 100_000),
    // Savings from July: +$2,000 a month.
    tx(2, '2026-07-15', 200_000), tx(2, '2026-08-15', 200_000), tx(2, '2026-09-15', 200_000),
    // The card from August: $1,000 paid off in September.
    tx(3, '2026-08-05', -50_000), tx(3, '2026-09-05', 100_000),
  ];
  const worth = buildNetWorth({ accounts, transactions: history, today: TODAY });

  test('money first, then debts; this month is today’s balances', () => {
    expect(worth.accounts).toEqual([
      { accountId: 1, name: 'Checking', kind: 'deposit' },
      { accountId: 2, name: 'Savings', kind: 'deposit' },
      { accountId: 3, name: 'Card', kind: 'debt' },
    ]);
    const now = worth.points[worth.points.length - 1]!;
    expect(now).toMatchObject({ month: '2026-09', ownedCents: 1_300_000, owedCents: 400_000, netCents: 900_000, complete: true });
    expect(now.balanceCents).toEqual({ 1: 300_000, 2: 1_000_000, 3: -400_000 });
  });

  test('each month-end from the running balance; an account is null before its history starts', () => {
    expect(worth.points.map((point) => [point.month, point.ownedCents, point.owedCents, point.netCents, point.complete])).toEqual([
      ['2026-06', 100_000, 0, 100_000, false],
      ['2026-07', 150_000 + 600_000, 0, 750_000, false],
      ['2026-08', 200_000 + 800_000, 500_000, 500_000, true],
      ['2026-09', 1_300_000, 400_000, 900_000, true],
    ]);
    expect(worth.points[0]!.balanceCents).toEqual({ 1: 100_000, 2: null, 3: null });
    expect(worth.completeFrom).toBe('2026-08');
  });

  test('every month: held − owed = net, and they are the accounts’ own balances', () => {
    for (const point of worth.points) {
      expect(point.netCents).toBe(point.ownedCents - point.owedCents);
      const balances = Object.entries(point.balanceCents);
      const held = balances.filter(([id]) => Number(id) !== 3).reduce((sum, [, cents]) => sum + (cents ?? 0), 0);
      expect(point.ownedCents).toBe(held);
    }
  });

  test('a card holding a credit owes nothing; an overdrawn account holds less than nothing', () => {
    const now = buildNetWorth({ accounts: [account(1, 'Checking', -5_000, 'deposit'), account(2, 'Card', 2_500, 'debt')], transactions: [], today: TODAY }).points[0]!;
    expect(now).toMatchObject({ ownedCents: -5_000, owedCents: 0, netCents: -5_000, complete: true });
  });

  test('an account with no transactions counts from this month; no accounts, no points', () => {
    const worth = buildNetWorth({ accounts: [account(1, 'Checking', 300_000)], transactions: [], today: TODAY });
    expect(worth.points).toHaveLength(1);
    expect(worth.points[0]).toMatchObject({ month: '2026-09', netCents: 300_000, complete: true });
    expect(buildNetWorth({ accounts: [], transactions: [], today: TODAY })).toEqual({ accounts: [], points: [] });
  });

  test('rows dated after today are not history', () => {
    const worth = buildNetWorth({ accounts: [account(1, 'Checking', 300_000)], transactions: [tx(1, '2026-10-02', -50_000)], today: TODAY });
    expect(worth.points.map((point) => point.month)).toEqual(['2026-09']);
    expect(worth.points[0]!.netCents).toBe(300_000);
  });

  test('on every day of a year: one point a month with no gaps, ending on today’s balances', () => {
    for (let offset = 0; offset < 366; offset += 1) {
      const today = addDaysISO('2026-01-01', offset);
      const accounts = [{ ...account(1, 'Checking', 300_000), startingBalanceDate: today }, { ...account(2, 'Card', -100_000, 'debt'), startingBalanceDate: today }];
      const rows = [tx(1, addDaysISO(today, -200), 10_000), tx(2, addDaysISO(today, -100), -5_000)];
      const { points } = buildNetWorth({ accounts, transactions: rows, today });
      const months = points.map((point) => point.month);
      expect(months[months.length - 1], today).toBe(today.slice(0, 7));
      months.forEach((month, i) => {
        if (i === 0) return;
        const [year, m] = months[i - 1]!.split('-').map(Number) as [number, number];
        expect(month, today).toBe(m === 12 ? `${year + 1}-01` : `${year}-${String(m + 1).padStart(2, '0')}`);
      });
      expect(points[points.length - 1], today).toMatchObject({ ownedCents: 300_000, owedCents: 100_000, netCents: 200_000, complete: true });
    }
  });
});

describe('netWorthChange', () => {
  const point = (month: string, netCents: number, complete = true) => ({ month, ownedCents: netCents, owedCents: 0, netCents, balanceCents: {}, complete });
  const points = [point('2026-06', 100_000, false), point('2026-07', 400_000), point('2026-08', 500_000), point('2026-09', 900_000)];

  test('between two months that both count every account', () => {
    expect(netWorthChange(points, '2026-08')).toEqual({ fromMonth: '2026-08', cents: 400_000 });
    expect(netWorthChange(points, '2026-07')).toEqual({ fromMonth: '2026-07', cents: 500_000 });
  });

  test('never from a month that left an account out, one that is not there, or this month itself', () => {
    expect(netWorthChange(points, '2026-06')).toBeNull();
    expect(netWorthChange(points, '2025-09')).toBeNull();
    expect(netWorthChange(points, '2026-09')).toBeNull();
    expect(netWorthChange([], '2026-08')).toBeNull();
  });
});
