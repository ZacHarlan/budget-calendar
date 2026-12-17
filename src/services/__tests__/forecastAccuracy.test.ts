import { describe, expect, test } from 'vitest';
import type { Account, EnrichedTransaction, ForecastAccuracyMonth, RecurringRule } from '../../types';
import { addDaysISO, addMonthsISO, monthStartISO } from '../dateUtils';
import { completeMonthsBefore, forecastAccuracy } from '../forecastAccuracy';
import { nameTransactions, seriesKeyOf } from '../merchantTotals';
import { planForecast } from '../planForecast';

let nextId = 1;
const account = (id: number, balance: number, today: string, kind?: Account['kind']): Account => ({
  id, name: `Account ${id}`, startingBalanceCents: balance, startingBalanceDate: today, createdAt: '', ...(kind && { kind }),
});
const tx = (accountId: number, date: string, amountCents: number, merchant: string, category: string): EnrichedTransaction => ({
  id: nextId++, accountId, date, description: merchant.toUpperCase(), amountCents, source: 'simplefin', createdAt: '', merchant, effectiveCategory: category,
});

/**
 * A perfectly regular invented household on checking (account 1): pay every
 * 14 days from a fixed Friday, rent on the 3rd, the phone on the 15th and a
 * streaming plan on the 20th (due days ≤ 28, so every month has them). No
 * everyday spending at all — nothing a forecast could miss.
 */
function regularHistory(today: string): EnrichedTransaction[] {
  const rows: EnrichedTransaction[] = [];
  const from = addMonthsISO(monthStartISO(today), -15);
  for (let date = '2024-01-05'; date <= today; date = addDaysISO(date, 14)) {
    if (date >= from) rows.push(tx(1, date, 210_000, 'Acme Payroll', 'Income'));
  }
  for (let month = from; month <= today; month = addMonthsISO(month, 1)) {
    const bills: [string, number, string, string][] = [
      ['03', -150_000, 'Maple Groves Apartments', 'Housing'],
      ['15', -8_000, 'Phone Co', 'Phone & Internet'],
      ['20', -1_599, 'Streamy', 'Subscriptions & Streaming'],
    ];
    for (const [day, cents, merchant, category] of bills) {
      const date = `${month.slice(0, 7)}-${day}`;
      if (date <= today) rows.push(tx(1, date, cents, merchant, category));
    }
  }
  return rows;
}

const household = (today: string) => ({
  accounts: [account(1, 400_000, today)],
  transactions: regularHistory(today),
  rules: [] as RecurringRule[],
  exceptions: [],
  today,
});

const judged = (months: ForecastAccuracyMonth[]) => months.flatMap((month) => (month.judgeable ? [month] : []));

describe('completeMonthsBefore', () => {
  test('the last complete months, oldest first — the month under way is never one of them', () => {
    expect(completeMonthsBefore('2026-12-13', 3)).toEqual(['2026-09', '2026-10', '2026-11']);
    expect(completeMonthsBefore('2026-12-01', 3)).toEqual(['2026-09', '2026-10', '2026-11']);
    expect(completeMonthsBefore('2026-01-31', 3)).toEqual(['2025-10', '2025-11', '2025-12']);
    expect(completeMonthsBefore('2026-03-31', 1)).toEqual(['2026-02']);
  });
});

describe('forecastAccuracy', () => {
  test('a perfectly regular household is forecast to the cent, end and low point alike', () => {
    const result = forecastAccuracy(household('2026-12-13'));
    expect(result.months.map((month) => [month.month, month.asOf, month.judgeable])).toEqual([
      ['2026-09', '2026-08-31', true],
      ['2026-10', '2026-09-30', true],
      ['2026-11', '2026-10-31', true],
    ]);
    for (const month of judged(result.months)) {
      expect(month.offByCents).toBe(0);
      expect(month.expectedEndCents).toBe(month.actualEndCents);
      expect(month.expectedLowCents).toBe(month.actualLowCents);
    }
    expect(result.averageOffCents).toBe(0);
  });

  test('the actual figures are the real running balance at the month end and its lowest day', () => {
    const today = '2026-12-13';
    const input = household(today);
    const [, , november] = forecastAccuracy(input).months;
    // Back from today's balance: November ends where today stands, less what happened since.
    const sinceNovember = input.transactions.filter((row) => row.date > '2026-11-30').reduce((sum, row) => sum + row.amountCents, 0);
    expect(november).toMatchObject({ judgeable: true, actualEndCents: 400_000 - sinceNovember });
  });

  test('a surprise is measured: an unplanned $500 in November is a $500 miss for November alone', () => {
    const input = household('2026-12-13');
    input.transactions.push(tx(1, '2026-11-10', -50_000, 'Northwind Auto Repair', 'Auto & Transport'));
    const result = forecastAccuracy(input);
    const [september, october, november] = result.months;
    expect(september).toMatchObject({ judgeable: true, offByCents: 0 });
    expect(october).toMatchObject({ judgeable: true, offByCents: 0 });
    expect(november).toMatchObject({ judgeable: true, offByCents: -50_000 });
    if (november?.judgeable) expect(november.actualLowCents).toBeLessThanOrEqual(november.expectedLowCents);
    expect(result.averageOffCents).toBe(Math.round(50_000 / 3));
  });

  test('a month with an account connected later is not judged — and says why', () => {
    const today = '2026-12-13';
    const input = household(today);
    input.accounts.push(account(2, -120_000, today, 'debt'));
    // The card's history starts on October 10: September and October began before it was connected.
    for (const date of ['2026-10-10', '2026-11-10', '2026-12-10']) input.transactions.push(tx(2, date, -4_000, 'Hy-Vee', 'Groceries'));

    const all = forecastAccuracy(input).months;
    expect(all.map((month) => (month.judgeable ? 'judged' : month.reason))).toEqual(['connected-later', 'connected-later', 'judged']);

    // Checking alone was there all along.
    const checking = forecastAccuracy({ ...input, accountIds: new Set([1]) }).months;
    expect(checking.every((month) => month.judgeable)).toBe(true);
  });

  test('nothing to judge: no accounts, or no history before the month', () => {
    const empty = forecastAccuracy({ accounts: [], transactions: [], rules: [], exceptions: [], today: '2026-12-13' });
    expect(empty.months.every((month) => !month.judgeable && month.reason === 'no-history')).toBe(true);
    expect(empty.averageOffCents).toBeNull();

    const quiet = forecastAccuracy({ accounts: [account(1, 10_000, '2026-12-13')], transactions: [], rules: [], exceptions: [], today: '2026-12-13' });
    expect(quiet.averageOffCents).toBeNull();
  });

  test('it judges the forecast the page shows: a proposal turned off there is turned off here too', () => {
    const input = household('2026-12-13');
    const payroll = planForecast({ ...input, months: 1 }).detected.find((item) => item.description === 'Acme Payroll')!;
    // With the paycheck averaged in rather than dated, a month with three paydays is no longer forecast exactly.
    const off = forecastAccuracy({ ...input, ignoredKeys: new Set([payroll.key]) });
    expect(off.averageOffCents).toBeGreaterThan(0);
  });

  test('a cancellation counts from the day it was made: before the month, the forecast knew; after, it did not', () => {
    const today = '2026-12-13';
    const input = household(today);
    // Streamy was cancelled after its October charge: no November or December charge.
    const transactions = input.transactions.filter((row) => !(row.merchant === 'Streamy' && row.date > '2026-10-31'));
    const streamy = seriesKeyOf(nameTransactions(transactions).find((row) => row.merchant === 'Streamy')!);
    const november = (cancelledOn?: string) =>
      forecastAccuracy({ ...input, transactions, ...(cancelledOn && { cancelled: new Map([[streamy, cancelledOn]]) }) }).months.find((month) => month.month === '2026-11')!;

    const unknown = november();
    expect(unknown.judgeable && unknown.offByCents).toBe(1_599); // expected the charge; it never came
    const known = november('2026-10-25');
    expect(known.judgeable && known.offByCents).toBe(0);
    const later = november('2026-12-10');
    expect(later.judgeable && later.offByCents).toBe(1_599);
  });

  test('REGRESSION: bills saved today from the proposals do not vanish from earlier months (a saved rule starts at its last payment)', () => {
    const input = household('2026-12-13');
    const rules = planForecast({ ...input, months: 1 }).detected.map((item, index) => ({ ...item.rule, id: index + 1, createdAt: '2026-12-13T15:00:00.000Z' }));
    expect(rules.every((rule) => rule.startDate > '2026-11-01')).toBe(true);
    // Not saved yet on any as-of day: the page then proposed them from the history, as here.
    const result = forecastAccuracy({ ...input, rules });
    expect(judged(result.months)).toHaveLength(3);
    expect(result.averageOffCents).toBe(0);
    // With no readable creation day, a rule that had not started is left out the same way.
    expect(forecastAccuracy({ ...input, rules: rules.map((rule) => ({ ...rule, createdAt: '' })) }).averageOffCents).toBe(0);
  });

  test('bills saved long ago are projected by their rules — and still forecast to the cent', () => {
    const input = household('2026-12-13');
    const rules = planForecast({ ...input, months: 1 }).detected.map((item, index) => ({
      ...item.rule, id: index + 1, // A year earlier, on the same rhythm (52 weeks for the pay, 12 months for the bills).
      startDate: item.rule.frequency.kind === 'weekly' ? addDaysISO(item.rule.startDate, -364) : addMonthsISO(item.rule.startDate, -12),
      createdAt: '2025-12-20T15:00:00.000Z',
    }));
    const result = forecastAccuracy({ ...input, rules });
    expect(judged(result.months)).toHaveLength(3);
    expect(result.averageOffCents).toBe(0);
  });
});

describe('forecastAccuracy — every day of a year', () => {
  // Every "today" in a year, a month per test so each stays quick on a slow machine.
  const months = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`);
  const daysOf = (month: string) => Array.from({ length: 31 }, (_, i) => addDaysISO(`${month}-01`, i)).filter((day) => day.startsWith(month));

  test.each(months)('a perfectly regular household is judged accurate to the cent, whatever day it is (%s)', (month) => {
    const missed = daysOf(month).flatMap((today) => {
      const result = forecastAccuracy(household(today));
      return result.months.length === 3 && result.months.every((row) => row.judgeable) && result.averageOffCents === 0
        ? []
        : [[today, result.averageOffCents, result.months.map((row) => (row.judgeable ? row.offByCents : row.reason))]];
    });
    expect(missed).toEqual([]);
  });

  test.each(months)('a messy household never throws and always gives whole-cent figures (%s)', (month) => {
    for (const today of daysOf(month)) {
      const input = household(today);
      input.accounts.push(account(2, -250_000, today, 'debt'));
      // Everyday spending of varying size on most days, and a card payment every 30 days, for 200 days.
      for (let i = 1; i <= 200; i += 1) {
        const date = addDaysISO(today, -i);
        input.transactions.push(tx(2, date, -((i * 3_731) % 12_000) - 500, i % 3 === 0 ? 'Hy-Vee' : 'Corner Cafe', i % 3 === 0 ? 'Groceries' : 'Dining & Takeout'));
        if (i % 30 === 7) {
          input.transactions.push(tx(1, date, -60_000, 'Northwind Card Payment', 'Credit Card Payments'));
          input.transactions.push(tx(2, date, 60_000, 'Payment Thank You', 'Credit Card Payments'));
        }
      }
      const result = forecastAccuracy(input);
      expect(result.months).toHaveLength(3);
      expect(judged(result.months)).toHaveLength(3);
      for (const row of judged(result.months)) {
        for (const cents of [row.expectedEndCents, row.actualEndCents, row.offByCents, row.expectedLowCents, row.actualLowCents]) {
          expect(Number.isInteger(cents)).toBe(true);
        }
        expect(row.actualLowCents).toBeLessThanOrEqual(row.actualEndCents);
        expect(row.expectedLowCents).toBeLessThanOrEqual(row.expectedEndCents);
      }
    }
  });
});
