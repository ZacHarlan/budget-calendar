import { describe, expect, test } from 'vitest';
import type { Account, EnrichedTransaction, RecurringRule } from '../../types';
import { buildForecast } from '../forecast';

const TODAY = '2026-09-23';

const account = (startingBalanceCents: number, id = 1): Account => ({
  id,
  name: `Account ${id}`,
  startingBalanceCents,
  startingBalanceDate: TODAY,
  createdAt: '2026-01-01T00:00:00.000Z',
});

let nextRuleId = 1;
const rule = (description: string, amountCents: number, frequency: RecurringRule['frequency'], startDate: string, category?: string): RecurringRule => ({
  id: nextRuleId++,
  accountId: 1,
  description,
  amountCents,
  frequency,
  startDate,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...(category !== undefined && { category }),
});

const forecast = (rules: RecurringRule[], options: { balance?: number; transactions?: EnrichedTransaction[]; months?: number; variable?: number; variableIncome?: number; internal?: number } = {}) =>
  buildForecast({
    accounts: [account(options.balance ?? 100_000)],
    transactions: options.transactions ?? [],
    rules,
    exceptions: [],
    today: TODAY,
    months: options.months ?? 3,
    variableSpendCentsPerMonth: options.variable ?? 0,
    variableIncomeCentsPerMonth: options.variableIncome ?? 0,
    variableInternalNetCentsPerMonth: options.internal ?? 0,
  });

describe('buildForecast', () => {
  test('lays out expected income and expenses month by month', () => {
    const result = forecast([
      rule('Paycheck', 250_000, { kind: 'weekly', intervalWeeks: 2 }, '2026-09-25', 'Income'),
      rule('Mortgage', -150_000, { kind: 'monthlyDay', day: 3 }, '2026-09-03', 'Housing'),
    ]);

    expect(result.months.map((m) => m.month)).toEqual(['2026-09', '2026-10', '2026-11']);
    // September has one more payday (the 25th) and no mortgage left — the 3rd has passed.
    expect(result.months[0]).toMatchObject({ incomeCents: 250_000, expenseCents: 0, netCents: 250_000 });
    // October: two paydays (9th, 23rd) and one mortgage.
    expect(result.months[1]).toMatchObject({ incomeCents: 500_000, expenseCents: 150_000, netCents: 350_000 });
  });

  test('the balance line carries forward, so the end of one month starts the next', () => {
    const result = forecast([rule('Paycheck', 100_000, { kind: 'monthlyDay', day: 15 }, '2026-09-15')], { balance: 50_000 });
    expect(result.startBalanceCents).toBe(50_000);
    // One paycheck in each of October and November; September's 15th already passed.
    expect(result.months.map((m) => m.endBalanceCents)).toEqual([50_000, 150_000, 250_000]);
  });

  test('finds the low point — the day an overdraft would happen', () => {
    const result = forecast(
      [
        rule('Rent', -200_000, { kind: 'monthlyDay', day: 1 }, '2026-10-01'),
        rule('Paycheck', 250_000, { kind: 'monthlyDay', day: 10 }, '2026-10-10'),
      ],
      { balance: 80_000 },
    );
    // Rent lands before the paycheck, so the balance dips below zero on the 1st.
    expect(result.low).toEqual({ date: '2026-10-01', balanceCents: -120_000 });
    expect(result.months[1]).toMatchObject({ lowBalanceCents: -120_000, lowDate: '2026-10-01', endBalanceCents: 130_000 });
  });

  test('card payments are not called spending, but they are in the month’s transfers and its net', () => {
    const result = forecast([rule('Card payment', -100_000, { kind: 'monthlyDay', day: 15 }, '2026-10-15', 'Credit Card Payments')], {
      balance: 500_000,
    });
    const october = result.months[1]!;
    expect(october).toMatchObject({ expenseCents: 0, transfersNetCents: -100_000, netCents: -100_000 });
    // …but the money really left the account.
    expect(october.endBalanceCents).toBe(400_000);
  });

  test('transactions already dated in the future are part of the forecast', () => {
    const scheduled: EnrichedTransaction = {
      id: 1,
      accountId: 1,
      date: '2026-10-05',
      description: 'Insurance renewal',
      amountCents: -75_000,
      source: 'manual',
      createdAt: '2026-09-01T00:00:00.000Z',
      effectiveCategory: 'Insurance',
    };
    const result = forecast([], { transactions: [scheduled], balance: 100_000 });
    expect(result.months[1]).toMatchObject({ expenseCents: 75_000, endBalanceCents: 25_000 });
  });

  test('today is where the forecast starts: past days are never counted', () => {
    const result = forecast([rule('Old bill', -10_000, { kind: 'monthlyDay', day: 1 }, '2026-01-01')], { balance: 100_000 });
    // September's 1st is in the past, so September shows no expense.
    expect(result.months[0]).toMatchObject({ expenseCents: 0 });
    expect(result.months[1]).toMatchObject({ expenseCents: 10_000 });
  });

  test('with nothing recurring, it reports a flat balance rather than guessing', () => {
    const result = forecast([], { balance: 250_000 });
    expect(result.months.every((m) => m.incomeCents === 0 && m.expenseCents === 0)).toBe(true);
    expect(result.months.map((m) => m.endBalanceCents)).toEqual([250_000, 250_000, 250_000]);
    expect(result.low).toEqual({ date: TODAY, balanceCents: 250_000 });
  });

  test('the horizon is honoured', () => {
    expect(forecast([], { months: 6 }).months).toHaveLength(6);
    expect(forecast([], { months: 6 }).horizonEnd).toBe('2027-02-28');
  });
});

describe('buildForecast — everyday spending', () => {
  test('counts average non-repeating spending, or the surplus would be fiction', () => {
    const withoutIt = forecast([rule('Paycheck', 300_000, { kind: 'monthlyDay', day: 10 }, '2026-10-10', 'Income')], { balance: 0 });
    const withIt = forecast([rule('Paycheck', 300_000, { kind: 'monthlyDay', day: 10 }, '2026-10-10', 'Income')], { balance: 0, variable: 200_000 });

    expect(withoutIt.months[1]).toMatchObject({ expenseCents: 0, netCents: 300_000 });
    const october = withIt.months[1]!;
    // Spread per day, so a 31-day October costs a little more than the 30-day average.
    expect(october).toMatchObject({ recurringExpenseCents: 0, variableSpendCents: 206_666, expenseCents: 206_666, netCents: 93_334 });
    expect(withIt.months[2]!.variableSpendCents).toBe(200_000); // 30-day November
    // …and it comes off the balance too, not just the summary line.
    expect(october.endBalanceCents).toBeLessThan(withoutIt.months[1]!.endBalanceCents);
  });

  test('the part-spent current month only forecasts the days after today', () => {
    // Today (the 23rd) is already in the balance; 7 days are left of September, so 7/30 of a month.
    const result = forecast([], { variable: 300_000 });
    expect(result.months[0]!.variableSpendCents).toBe(70_000);
    expect(result.months[1]!.variableSpendCents).toBe(310_000); // all 31 days of October
  });

  test('it drags the low point down, which is the point of including it', () => {
    const lean = forecast([], { balance: 100_000, variable: 150_000 });
    expect(lean.low.balanceCents).toBeLessThan(0);
  });
});

describe('buildForecast — irregular income', () => {
  test('counts averaged income with no fixed date, the mirror of everyday spending', () => {
    const result = forecast([], { balance: 0, variableIncome: 300_000, variable: 100_000 });
    const october = result.months[1]!;
    expect(october).toMatchObject({ recurringIncomeCents: 0, irregularIncomeCents: 310_000, incomeCents: 310_000 });
    // Net is the two averages against each other…
    expect(october.variableSpendCents).toBe(103_334);
    expect(october.netCents).toBe(310_000 - 103_334);
    // …and the balance rises, rather than only ever falling.
    expect(october.endBalanceCents).toBeGreaterThan(result.months[0]!.endBalanceCents);
  });
});

describe('buildForecast — money moved to cards and loans', () => {
  test('lowers the balance and shows under transfers, but is never called spending', () => {
    const result = forecast([], { balance: 500_000, internal: -300_000 });
    const october = result.months[1]!;
    expect(october).toMatchObject({ expenseCents: 0, transfersNetCents: -310_000, netCents: -310_000 });
    expect(october.endBalanceCents).toBeLessThan(result.months[0]!.endBalanceCents);
  });
});

describe('buildForecast — bills already paid', () => {
  const phoneRow = (date: string): EnrichedTransaction => ({
    id: Number(date.replace(/-/g, '')), accountId: 1, date, description: 'PHONE CO', amountCents: -8_000, source: 'simplefin', createdAt: '', merchant: 'Phone Co',
  });
  const phone = rule('Phone Co', -8_000, { kind: 'monthlyDay', day: 26 }, '2026-01-26');
  const history = ['2026-06-26', '2026-07-26', '2026-08-26'].map(phoneRow);

  test('a bill paid a few days early is not projected again (and not counted twice)', () => {
    const paidEarly = forecast([phone], { transactions: [...history, phoneRow('2026-09-22')] });
    expect(paidEarly.occurrences.map((o) => o.date)).not.toContain('2026-09-26');
    expect(paidEarly.months[0]!.recurringExpenseCents).toBe(0);
  });

  test('an unpaid one still is', () => {
    const unpaid = forecast([phone], { transactions: history });
    expect(unpaid.occurrences.map((o) => o.date)).toContain('2026-09-26');
    expect(unpaid.months[0]!.recurringExpenseCents).toBe(8_000);
  });
});

describe('buildForecast — each month adds up', () => {
  test('In − Out + transfers = Net = the change in end balance, every month, to the cent', () => {
    const result = forecast(
      [
        rule('Paycheck', 250_000, { kind: 'weekly', intervalWeeks: 2 }, '2026-09-25', 'Income'),
        rule('Rent', -150_000, { kind: 'monthlyDay', day: 1 }, '2026-10-01'),
        rule('Card payment', -40_000, { kind: 'monthlyDay', day: 20 }, '2026-10-20', 'Credit Card Payments'),
      ],
      { balance: 123_456, months: 6, variable: 211_111, variableIncome: 33_333, internal: -17_777 },
    );
    let previous = result.startBalanceCents;
    for (const month of result.months) {
      expect(month.incomeCents - month.expenseCents + month.transfersNetCents).toBe(month.netCents);
      expect(month.endBalanceCents - previous).toBe(month.netCents);
      previous = month.endBalanceCents;
    }
  });
});

describe('buildForecast — the current month', () => {
  const row = (date: string, amountCents: number, effectiveCategory: string): EnrichedTransaction => ({
    id: Number(date.replace(/-/g, '')) + amountCents, accountId: 1, date, description: 'X', amountCents, source: 'simplefin', createdAt: '', effectiveCategory,
  });

  test('says what already happened this month, apart from what is still to come', () => {
    const transactions = [
      row('2026-08-30', -99_999, 'Groceries'), // last month: not this month's
      row('2026-09-05', 250_000, 'Income'),
      row('2026-09-12', -30_000, 'Groceries'),
      row(TODAY, -5_000, 'Dining & Takeout'), // today counts as already happened
      row('2026-09-15', -40_000, 'Credit Card Payments'),
    ];
    const result = forecast([], { transactions, variable: 300_000 });
    expect(result.months[0]!.actual).toEqual({ through: TODAY, incomeCents: 250_000, expenseCents: 35_000, transfersNetCents: -40_000, netCents: 175_000 });
    // What is still to come starts tomorrow: today's spending is not also averaged in.
    expect(result.months[0]!.expenseCents).toBe(70_000);
    // Later months are all forecast.
    expect(result.months[1]!.actual).toBeUndefined();
  });
});
