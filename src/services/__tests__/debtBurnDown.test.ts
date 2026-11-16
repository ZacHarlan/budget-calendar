import { describe, expect, test } from 'vitest';
import type { Account, EnrichedTransaction } from '../../types';
import { buildBurnDown, byLender, lenderOf } from '../debtBurnDown';
import { planPayoff } from '../payoff';

const TODAY = '2026-10-10';
const card = (id: number, owedCents: number, extra: Partial<Account> = {}): Account => ({
  id, name: `Card ${id}`, kind: 'debt', startingBalanceCents: -owedCents, startingBalanceDate: TODAY, aprBps: 2_000, minimumPaymentCents: 10_000, createdAt: '', ...extra,
});
let nextId = 1;
const tx = (accountId: number, date: string, amountCents: number): EnrichedTransaction => ({
  id: nextId++, accountId, date, description: amountCents > 0 ? 'PAYMENT THANK YOU' : 'NORTHWIND STORE', amountCents, source: 'simplefin', createdAt: '',
});

describe('buildBurnDown — history, then the plan', () => {
  // Card 1: owes $3,000 today; paid $500 on Aug 15 and Sep 15, spent $200 on Sep 20. Card 2 connected in September.
  const accounts: Account[] = [card(1, 300_000), card(2, 100_000), { id: 3, name: 'Checking', startingBalanceCents: 50_000, startingBalanceDate: TODAY, createdAt: '' }];
  const transactions = [tx(1, '2026-08-15', 50_000), tx(1, '2026-09-15', 50_000), tx(1, '2026-09-20', -20_000), tx(2, '2026-09-25', -5_000), tx(3, '2026-09-01', 100_000)];
  const burnDown = buildBurnDown({ accounts, transactions, today: TODAY, budgetCents: 60_000, strategy: 'avalanche' });

  test('each debt month by month from its first transaction; null before it, never a guess', () => {
    expect(burnDown.series.map((s) => s.accountId)).toEqual([1, 2]); // checking is not a debt
    const actual = burnDown.points.filter((point) => point.kind === 'actual');
    expect(actual.map((point) => [point.month, point.owedCents[1], point.owedCents[2], point.complete])).toEqual([
      // Back-computed from today's $3,000: before Sep's payment (+$500) and purchase (−$200) it was $3,300; before Aug's, $3,800.
      ['2026-08', 330_000, null, false],
      ['2026-09', 300_000, 100_000, true],
      ['2026-10', 300_000, 100_000, true],
    ]);
    expect(actual[0]!.totalCents).toBe(330_000);
    expect(burnDown.completeFrom).toBe('2026-09');
  });

  test('the plan starts next month from exactly today’s balances and runs to zero', () => {
    const plan = burnDown.points.filter((point) => point.kind === 'plan');
    expect(plan[0]!.month).toBe('2026-11');
    expect(plan.at(-1)!.totalCents).toBe(0);
    expect(plan.at(-1)!.month).toBe(burnDown.plan.debtFreeMonth);
    // The same plan the Debt tab makes, month for month.
    expect(plan.map((point) => point.month)).toEqual(burnDown.plan.schedule.map((month) => month.month));
    // Every month after the first owes less than the one before (the budget beats the interest).
    for (let i = 1; i < plan.length; i += 1) expect(plan[i]!.totalCents).toBeLessThan(plan[i - 1]!.totalCents);
  });

  test('a card holding a credit owes nothing (not a negative debt); a paid-off card stays on the chart at zero', () => {
    const credit = buildBurnDown({ accounts: [card(1, -2_000)], transactions: [tx(1, '2026-09-10', 5_000)], today: TODAY, budgetCents: 10_000, strategy: 'avalanche' });
    expect(credit.points.filter((point) => point.kind === 'actual').map((point) => point.owedCents[1])).toEqual([0, 0]);
    expect(credit.points.some((point) => point.kind === 'plan')).toBe(false);
    expect(credit.series).toHaveLength(1);
  });

  test('more money each month means debt-free sooner', () => {
    const faster = buildBurnDown({ accounts, transactions, today: TODAY, budgetCents: 120_000, strategy: 'avalanche' });
    expect(faster.plan.debtFreeMonth! < burnDown.plan.debtFreeMonth!).toBe(true);
    expect(faster.points.filter((point) => point.kind === 'plan').length).toBeLessThan(burnDown.points.filter((point) => point.kind === 'plan').length);
  });
});

describe('planPayoff — the monthly schedule', () => {
  const debts = [
    { accountId: 1, name: 'A', owedCents: 100_000, aprBps: 2_400, aprSource: 'set' as const, minimumCents: 5_000, minimumSource: 'set' as const, recentMonthlyPaymentCents: 0 },
    { accountId: 2, name: 'B', owedCents: 50_000, aprBps: 1_200, aprSource: 'set' as const, minimumCents: 5_000, minimumSource: 'set' as const, recentMonthlyPaymentCents: 0 },
  ];

  test('one entry per month of the plan, each debt’s balance after that month’s payments', () => {
    const plan = planPayoff(debts, 30_000, 'avalanche', TODAY);
    expect(plan.schedule).toHaveLength(plan.months);
    expect(plan.schedule[0]).toEqual({ month: '2026-11', owedCents: { 1: 100_000 + 2_000 - 25_000, 2: 50_000 + 500 - 5_000 } });
    expect(plan.schedule.at(-1)!.owedCents).toEqual({ 1: 0, 2: 0 });
  });

  test('no schedule when the budget does not cover the minimums', () => {
    expect(planPayoff(debts, 5_000, 'avalanche', TODAY).schedule).toEqual([]);
  });
});

describe('byLender — the stacked view, by company owed', () => {
  test('the company is the bank part of the account name', () => {
    expect(lenderOf('Northwind Bank – Visa Card (1234)')).toBe('Northwind Bank');
    expect(lenderOf('Acme Card')).toBe('Acme Card');
  });

  test('one band per account, a lender\'s accounts kept together, named without the lender', () => {
    const stacked = byLender([
      { accountId: 1, name: 'Northwind Bank – Car Loan' },
      { accountId: 2, name: 'Acme Card' },
      { accountId: 3, name: 'Northwind Bank – Visa' },
    ]);
    expect(stacked.series).toEqual([
      { accountId: 1, name: 'Car Loan' },
      { accountId: 3, name: 'Visa' },
      { accountId: 2, name: 'Acme Card' },
    ]);
    expect(stacked.groups).toEqual([
      { name: 'Northwind Bank', accountIds: [1, 3] },
      { name: 'Acme Card', accountIds: [2] },
    ]);
  });
});
