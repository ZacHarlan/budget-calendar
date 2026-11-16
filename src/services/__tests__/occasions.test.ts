import { describe, expect, test } from 'vitest';
import type { RecurringRule } from '../../types';
import { fundingMonths, isOccasion, MAX_LEAD_MONTHS, occasionDay, occasionRule, occasionSpendWithin, planOccasions } from '../occasions';
import { projectFutureOccurrences } from '../recurrence';

const TODAY = '2026-09-25';
let nextId = 1;
const occasion = (name: string, month: number, day: number, budgetCents = 30_000): RecurringRule => ({
  id: nextId++,
  ...occasionRule({ name, month, day, budgetCents, accountId: 1 }, TODAY),
  createdAt: '',
});

describe('an occasion is a yearly planned expense', () => {
  test('saved as a yearly rule on its day, spending its budget, marked as an occasion', () => {
    const rule = occasionRule({ name: "  Sam's birthday ", month: 3, day: 14, budgetCents: 25_000, accountId: 7 }, TODAY);
    expect(rule).toEqual({
      accountId: 7,
      description: "Sam's birthday",
      amountCents: -25_000,
      frequency: { kind: 'everyNMonths', months: 12, day: 14 },
      startDate: '2026-03-14',
      purpose: 'occasion',
    });
    expect(isOccasion(rule)).toBe(true);
    expect(occasionDay({ ...rule, createdAt: '' })).toEqual({ month: 3, day: 14 });
  });

  test('projected once a year, on its day, from tomorrow on', () => {
    const rule = occasion('Anniversary', 10, 2);
    expect(projectFutureOccurrences([rule], [], TODAY, TODAY, '2028-12-31').map((o) => o.date)).toEqual(['2026-10-02', '2027-10-02', '2028-10-02']);
  });

  test('February 29 falls on the 28th in other years', () => {
    const rule = occasion('Leap-day birthday', 2, 29);
    expect(rule.startDate).toBe('2026-02-28');
    expect(projectFutureOccurrences([rule], [], TODAY, TODAY, '2028-12-31').map((o) => o.date)).toEqual(['2027-02-28', '2028-02-29']);
  });
});

describe('planOccasions: what to set aside', () => {
  test('each occasion once, soonest first; today still counts', () => {
    const rules = [occasion('Jordan', 1, 5), occasion('Anniversary', 9, 25), occasion('Riley', 11, 2)];
    const plan = planOccasions(rules, TODAY);
    expect(plan.upcoming.map((item) => [item.name, item.date, item.daysAway])).toEqual([
      ['Anniversary', '2026-09-25', 0],
      ['Riley', '2026-11-02', 38],
      ['Jordan', '2027-01-05', 102],
    ]);
    expect(plan.annualCents).toBe(90_000);
  });

  test('each budget goes aside in the month before its occasion, and several close together are spread back', () => {
    // $300 each: Oct 2, Nov 2, Jul 1, Jul 18, Jul 29, Aug 28, Sep 16.
    const rules = [[10, 2], [11, 2], [7, 1], [7, 18], [7, 29], [8, 28], [9, 16]].map(([month, day], i) => occasion(`Occasion ${i}`, month!, day!));
    const plan = planOccasions(rules, TODAY);
    expect(plan.schedule.map(({ month, cents, names }) => [month, cents, names])).toEqual([
      ['2026-09', 30_000, ['Occasion 0']], // Oct 2: September — this month
      ['2026-10', 30_000, ['Occasion 1']], // Nov 2
      ['2027-04', 30_000, ['Occasion 2']], // Jul 1 — moved back, June and May being taken
      ['2027-05', 30_000, ['Occasion 3']], // Jul 18
      ['2027-06', 30_000, ['Occasion 4']], // Jul 29 keeps the month before
      ['2027-07', 30_000, ['Occasion 5']], // Aug 28
      ['2027-08', 30_000, ['Occasion 6']], // Sep 16 (this year's has passed)
    ]);
    expect(plan.thisMonthCents).toBe(30_000);
    expect(plan.annualCents).toBe(210_000);
  });

  test('spread by amount, not count: a big one keeps its month, small ones move', () => {
    const big = occasion('Anniversary', 6, 20, 100_000);
    const small = [occasion('A', 6, 5, 10_000), occasion('B', 6, 10, 10_000)];
    const months = fundingMonths([big, ...small]);
    expect(months.get(big.id!)).toBe(5);
    expect([months.get(small[0]!.id!), months.get(small[1]!.id!)].sort()).toEqual([3, 4]);
  });

  test(`never more than ${MAX_LEAD_MONTHS} months ahead: beyond that they share`, () => {
    const crowd = Array.from({ length: MAX_LEAD_MONTHS + 1 }, (_, i) => occasion(`Kid ${i}`, 7, i + 1));
    const months = [...fundingMonths(crowd).values()];
    expect(new Set(months).size).toBe(MAX_LEAD_MONTHS);
    expect(Math.min(...months)).toBe(7 - MAX_LEAD_MONTHS);
  });

  test('the plan does not move as the months go by', () => {
    const rules = [[7, 1], [7, 18], [7, 29]].map(([month, day], i) => occasion(`Occasion ${i}`, month!, day!));
    const inMay = planOccasions(rules, '2027-05-10');
    expect(inMay.upcoming.map((item) => [item.fundMonth, item.saved])).toEqual([
      ['2027-04', true], // April has passed: taken as done
      ['2027-05', false],
      ['2027-06', false],
    ]);
    expect(inMay.thisMonthCents).toBe(30_000);
    expect(inMay.schedule.map((entry) => entry.month)).toEqual(['2027-05', '2027-06']);
  });

  test('added after its month has gone by, it is due this month', () => {
    // Sep 28 is three days off; its month (August) is over, and it was only added today.
    const late = { ...occasion('Jordan', 9, 28), createdAt: `${TODAY}T12:00:00.000Z` };
    expect(planOccasions([late], TODAY).upcoming[0]).toMatchObject({ date: '2026-09-28', fundMonth: '2026-09', saved: false });
    expect(planOccasions([late], TODAY).thisMonthCents).toBe(30_000);
    // Planned since last year, it would have been set aside in August.
    expect(planOccasions([{ ...late, createdAt: '2025-12-01T00:00:00.000Z' }], TODAY).upcoming[0]).toMatchObject({ fundMonth: '2026-08', saved: true });
  });

  test('nothing due this month when the nearest occasion is further off', () => {
    const plan = planOccasions([occasion('Jordan', 12, 28)], TODAY);
    expect(plan.thisMonthCents).toBe(0);
    expect(plan.schedule).toEqual([{ month: '2026-11', cents: 30_000, names: ['Jordan'] }]);
  });

  test('bills and pay are not occasions', () => {
    const bill: RecurringRule = { id: 99, accountId: 1, description: 'Rent', amountCents: -150_000, frequency: { kind: 'monthlyDay', day: 1 }, startDate: '2026-01-01', createdAt: '' };
    expect(planOccasions([bill], TODAY).upcoming).toEqual([]);
    expect(occasionSpendWithin([bill], '2026-06-01', TODAY)).toBe(0);
  });
});

describe('occasionSpendWithin', () => {
  test('what the occasions in a stretch were budgeted at', () => {
    const rules = [occasion('A', 7, 1), occasion('B', 8, 28, 50_000), occasion('C', 12, 1)];
    expect(occasionSpendWithin(rules, '2026-06-28', TODAY)).toBe(80_000);
    expect(occasionSpendWithin(rules, '2026-08-29', TODAY)).toBe(0);
  });
});
