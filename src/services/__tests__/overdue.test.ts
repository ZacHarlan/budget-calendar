import { describe, expect, test } from 'vitest';
import type { EnrichedTransaction, RecurringRule } from '../../types';
import { addDaysISO } from '../dateUtils';
import { detectRecurring } from '../recurringDetection';
import { findOverdue } from '../overdue';

let nextId = 1;
const tx = (date: string, amountCents: number, merchant: string, accountId = 1): EnrichedTransaction => ({
  id: nextId++, accountId, date, description: merchant.toUpperCase(), amountCents, source: 'simplefin', createdAt: '', merchant,
});
const monthly = (start: string, count: number, amountCents: number, merchant: string) =>
  Array.from({ length: count }, (_, i) => tx(addDaysISO(start, i * 30), amountCents, merchant));

const rule = (overrides: Partial<RecurringRule> = {}): RecurringRule => ({
  id: 1, accountId: 1, description: 'Phone Co', amountCents: -8_000, frequency: { kind: 'monthlyDay', day: 10 }, startDate: '2026-06-10', createdAt: '', ...overrides,
});

const run = (transactions: EnrichedTransaction[], today: string, rules: RecurringRule[] = []) =>
  findOverdue({ rules, exceptions: [], detected: detectRecurring(transactions.filter((row) => row.date <= today)), transactions, today });

describe('findOverdue — patterns found in history', () => {
  const bills = monthly('2026-06-10', 3, -8_000, 'Phone Co'); // Jun 10, Jul 10, Aug 9 (a day early) → due on the 10th

  test('a monthly bill that has not come out on time is flagged, with how late it is', () => {
    const [item] = run(bills, '2026-09-15');
    expect(item).toMatchObject({ description: 'Phone Co', kind: 'bill', expectedCents: -8_000, expectedDate: '2026-09-10', daysLate: 5 });
  });

  test('REGRESSION: a bill paid a day early is not treated as due again the next day', () => {
    // Anchoring on the payment date (Aug 9) made the "next" one Aug 10 — the same bill —
    // which then looked 36 days late and was dismissed as stopped, hiding the real miss.
    expect(run(bills, '2026-08-15')).toEqual([]);
  });

  test('a few days of grace before raising anything', () => {
    expect(run(bills, '2026-09-13')).toEqual([]);
  });

  test('silent for longer than its own rhythm means it probably stopped, not that it is late', () => {
    expect(run(bills, '2026-11-20')).toEqual([]);
  });

  test('a missing paycheck is flagged too', () => {
    const pay = Array.from({ length: 5 }, (_, i) => tx(addDaysISO('2026-07-03', i * 14), 250_000, 'Acme Corp'));
    // Last on Aug 28, so Sep 11 is expected; on the 16th it is 5 days late.
    expect(run(pay, '2026-09-16')).toEqual([expect.objectContaining({ kind: 'income', description: 'Acme Corp', expectedDate: '2026-09-11', daysLate: 5 })]);
  });

  test('REGRESSION: a price rise is still the bill being paid', () => {
    const streamy = [...monthly('2026-04-12', 5, -1_549, 'Streamy'), tx('2026-09-10', -1_799, 'Streamy')];
    expect(run(streamy, '2026-09-20')).toEqual([]);
    // …and it is not flagged later in the month either.
    expect(run(streamy, '2026-10-01')).toEqual([]);
  });

  test('REGRESSION: a raise is still the paycheck arriving', () => {
    const pay = [...Array.from({ length: 5 }, (_, i) => tx(addDaysISO('2026-06-05', i * 14), 250_000, 'Acme Corp')), tx('2026-08-14', 300_000, 'Acme Corp')];
    expect(run(pay, '2026-08-20')).toEqual([]);
  });

  test('a cancelled yearly charge is flagged for weeks, not for a year', () => {
    const renewals = [tx('2024-03-15', -13_900, 'Shopmart Membership'), tx('2025-03-15', -13_900, 'Shopmart Membership')].map((row) => ({
      ...row,
      effectiveCategory: 'Subscriptions & Streaming',
    }));
    expect(run(renewals, '2026-03-20')).toHaveLength(1);
    expect(run(renewals, '2026-06-20')).toEqual([]);
  });
});

describe('findOverdue — saved rules', () => {
  const history = [tx('2026-06-01', -5_000, 'Groceries')]; // data starts June 1

  test('the latest expected payment with nothing matching is flagged', () => {
    expect(run(history, '2026-09-16', [rule()])).toEqual([
      expect.objectContaining({ key: 'rule|1|2026-09-10', description: 'Phone Co', expectedDate: '2026-09-10', daysLate: 6 }),
    ]);
  });

  test('a payment a few days early or a little different in size still counts as paid', () => {
    expect(run([...history, tx('2026-09-06', -9_000, 'PHONE CO WIRELESS')], '2026-09-16', [rule()])).toEqual([]);
  });

  test('a payment far off in size, or the wrong way round, does not count', () => {
    expect(run([...history, tx('2026-09-10', -90_000, 'X')], '2026-09-16', [rule()])).toHaveLength(1);
    expect(run([...history, tx('2026-09-10', 8_000, 'X')], '2026-09-16', [rule()])).toHaveLength(1);
  });

  test('REGRESSION: an unrelated payment of the same size does not pay a bill with a known payee', () => {
    const phoneHistory = ['2026-06-10', '2026-07-10', '2026-08-10'].map((date) => tx(date, -8_000, 'Northwind Mobile'));
    const unrelated = tx('2026-09-10', -8_000, 'Burrito Barn');
    expect(run([...history, ...phoneHistory, unrelated], '2026-09-16', [rule()])).toHaveLength(1);
  });

  test('REGRESSION: a bill paid a week late counts as paid', () => {
    const insurance = rule({ description: 'Car insurance', amountCents: -12_000 });
    const paid = ['2026-06-10', '2026-07-10', '2026-08-10'].map((date) => tx(date, -12_000, 'Acme Insurance'));
    const late = tx('2026-09-18', -12_000, 'Acme Insurance');
    for (const today of ['2026-09-19', '2026-09-25', '2026-10-08']) {
      expect(run([...history, ...paid, late], today, [insurance])).toEqual([]);
    }
  });

  test('never judges a date from before the bank data begins', () => {
    const lateData = [tx('2026-09-12', -5_000, 'Groceries')]; // first data after the Sep 10 due date
    expect(run(lateData, '2026-09-16', [rule()])).toEqual([]);
  });

  test('a skipped occurrence is not overdue', () => {
    const skipped = findOverdue({
      rules: [rule()],
      exceptions: [{ ruleId: 1, originalDate: '2026-09-10', kind: 'skip' }],
      detected: [],
      transactions: history,
      today: '2026-09-16',
    });
    expect(skipped.map((o) => o.expectedDate)).not.toContain('2026-09-10');
  });
});
