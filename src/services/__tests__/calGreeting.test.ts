import { describe, expect, test } from 'vitest';
import type { Account, Budget, EnrichedTransaction, RecurringRule } from '../../types';
import { calCelebrations, calGreeting, type CalHousehold } from '../calGreeting';
import { addDaysISO, addMonthsISO, monthStartISO } from '../dateUtils';

// Invented households. Dates are relative to D, and every rule is weekly or every 2 weeks, so no month or weekend edge matters.
const D = '2026-06-10';
let ruleId = 1;
const checking = (cents = 500_000, extra: Partial<Account> = {}): Account => ({ id: 1, name: 'Checking', startingBalanceCents: cents, startingBalanceDate: addDaysISO(D, -30), createdAt: '', ...extra });
const every = (description: string, amountCents: number, firstIn: number, weeks: 1 | 2 = 1, accountId = 1): RecurringRule => ({
  id: ruleId++,
  accountId,
  description,
  amountCents,
  frequency: { kind: 'weekly', intervalWeeks: weeks },
  startDate: addDaysISO(D, firstIn),
  createdAt: '',
});
const household = (fields: Partial<CalHousehold>): CalHousehold => ({ accounts: [checking()], transactions: [], rules: [], exceptions: [], today: D, thresholdCents: 10_000, ...fields });

describe('Cal’s greeting: the single most useful fact today', () => {
  test('a quiet week', () => {
    expect(calGreeting(household({}))).toEqual({ kind: 'quiet', text: 'Quiet week ahead.' });
  });

  test('payday close', () => {
    expect(calGreeting(household({ rules: [every('Acme Corp Payroll', 210_000, 3, 2)] }))).toEqual({ kind: 'payday', text: 'Payday in 3 days.' });
    expect(calGreeting(household({ rules: [every('Acme Corp Payroll', 210_000, 1, 2)] })).text).toBe('Payday tomorrow.');
    // Further off, it isn't the news.
    expect(calGreeting(household({ rules: [every('Acme Corp Payroll', 210_000, 5, 2)] })).kind).toBe('quiet');
  });

  test('a bill due tomorrow comes before payday; the week’s bills before a quiet week', () => {
    expect(calGreeting(household({ rules: [every('Acme Corp Payroll', 210_000, 2, 2), every('Phone Co', -4_500, 1, 2)] }))).toEqual({ kind: 'bill', text: 'Phone Co due tomorrow — $45.00.' });
    expect(calGreeting(household({ rules: [every('Phone Co', -4_500, 4, 2), every('Streamy', -1_599, 6, 2)] }))).toEqual({ kind: 'bills-week', text: '2 bills this week, $60.99 in all.' });
  });

  test('a balance about to run low comes first — each account on its own, and overdrawn said plainly', () => {
    // $140 less a $45 bill tomorrow: $95, under the $100 threshold — before payday the day after.
    const tight = household({ accounts: [checking(14_000)], rules: [every('Phone Co', -4_500, 1, 2), every('Acme Corp Payroll', 210_000, 2, 2)] });
    expect(calGreeting(tight)).toEqual({ kind: 'low', text: 'Heads up: Checking dips to $95.00 on Thu, Jun 11.' });
    const overdrawn = household({ accounts: [checking(3_000)], rules: [every('Rent', -150_000, 4, 2)] });
    expect(calGreeting(overdrawn)).toEqual({ kind: 'low', text: 'Heads up: Checking could go overdrawn on Sun, Jun 14.' });
    // Money in savings doesn't hide checking running short.
    const savings: Account = { id: 2, name: 'Savings', startingBalanceCents: 5_000_000, startingBalanceDate: addDaysISO(D, -30), createdAt: '' };
    expect(calGreeting({ ...overdrawn, accounts: [checking(3_000), savings] }).kind).toBe('low');
  });

  test('the same day gives the same line; another day can change it', () => {
    const one = household({ rules: [every('Acme Corp Payroll', 210_000, 3, 2)] });
    expect(calGreeting(one)).toEqual(calGreeting(one));
    expect(calGreeting({ ...one, today: addDaysISO(D, 1) }).text).toBe('Payday in 2 days.');
  });
});

describe('Cal’s celebrations', () => {
  const lastMonth = addMonthsISO(monthStartISO(D), -1);
  const tx = (id: number, accountId: number, date: string, amountCents: number, category?: string): EnrichedTransaction => ({
    id,
    accountId,
    date,
    description: category ? 'CORNER MARKET' : 'PAYMENT THANK YOU',
    amountCents,
    source: 'simplefin',
    createdAt: '',
    ...(category && { category, effectiveCategory: category }),
  });
  const card: Account = { id: 2, name: 'Northwind Card', kind: 'debt', startingBalanceCents: -50_000, startingBalanceDate: addDaysISO(D, -90), createdAt: '' };
  const groceries: Budget = { id: 'b-food', name: 'Groceries', monthlyLimitCents: 30_000, rule: { categories: ['Groceries'] } };

  test('a debt paid to $0, a budget kept last month, the bank connected — each with a stable key', () => {
    const found = calCelebrations({
      accounts: [checking(), card],
      transactions: [tx(1, 2, addDaysISO(D, -10), 50_000), tx(2, 1, addDaysISO(lastMonth, 4), -12_000, 'Groceries')],
      budgets: [groceries],
      today: D,
      bankSynced: true,
    });
    expect(found).toEqual([
      { key: 'debt-paid|2', text: "Northwind Card is paid off. That's a big one — nicely done." },
      { key: `budget|b-food|${lastMonth.slice(0, 7)}`, text: 'You stayed under your Groceries budget in May 2026: $120.00 of $300.00.' },
      { key: 'first-sync', text: 'Your bank is connected — new transactions now come in by themselves.' },
    ]);
  });

  test('REGRESSION: a card paid in full every month is not “paid off” — only a debt that was owed the whole time, then cleared', () => {
    // Charges and a full payment each month: the balance touches $0 every few weeks.
    const everyMonth: EnrichedTransaction[] = [];
    let id = 100;
    for (let back = 110; back >= 10; back -= 30) {
      everyMonth.push(tx(id++, 2, addDaysISO(D, -back), -40_000));
      everyMonth.push(tx(id++, 2, addDaysISO(D, -back + 20), 40_000));
    }
    const revolving: Account = { ...card, startingBalanceCents: 0 };
    expect(calCelebrations({ accounts: [checking(), revolving], transactions: everyMonth, budgets: [], today: D, bankSynced: false })).toEqual([]);
  });

  test('REGRESSION: a budget made after last month began has nothing to celebrate for it — one made before (or before dates were kept) does', () => {
    const spent = [tx(2, 1, addDaysISO(lastMonth, 4), -12_000, 'Groceries')];
    const celebrate = (budget: Budget) => calCelebrations({ accounts: [checking()], transactions: spent, budgets: [budget], today: D, bankSynced: false });
    expect(celebrate({ ...groceries, createdAt: D })).toEqual([]);
    expect(celebrate({ ...groceries, createdAt: addDaysISO(lastMonth, 10) })).toEqual([]);
    expect(celebrate({ ...groceries, createdAt: addDaysISO(lastMonth, -1) })).toHaveLength(1);
    expect(celebrate(groceries)).toHaveLength(1);
  });

  test('nothing to celebrate: still owing, over budget (or unused), no sync yet', () => {
    expect(
      calCelebrations({ accounts: [checking(), card], transactions: [tx(2, 1, addDaysISO(lastMonth, 4), -40_000, 'Groceries')], budgets: [groceries, { ...groceries, id: 'b-other', name: 'Other', rule: { categories: ['Travel'] } }], today: D, bankSynced: false }),
    ).toEqual([]);
  });
});
