import { describe, expect, test } from 'vitest';
import type { Account, RecurringRule, WhatIfItem } from '../../types';
import { addDaysISO } from '../dateUtils';
import { analyzeHistory, projectPlan } from '../planForecast';
import { compareWhatIf, whatIfRules } from '../whatIf';

const TODAY = '2026-09-24';
/** The balance is known as of the day the forecast is made. */
const checking = (today: string): Account => ({ id: 1, name: 'Checking', startingBalanceCents: 500_000, startingBalanceDate: today, createdAt: '' });
const paycheck: RecurringRule = { id: 1, accountId: 1, description: 'Paycheck', amountCents: 250_000, category: 'Income', frequency: { kind: 'monthlyDay', day: 1 }, startDate: '2026-01-01', createdAt: '' };
const rent: RecurringRule = { id: 2, accountId: 1, description: 'Rent', amountCents: -150_000, frequency: { kind: 'monthlyDay', day: 5 }, startDate: '2026-01-05', createdAt: '' };

const item = (patch: Partial<WhatIfItem>): WhatIfItem => ({ id: 'a', label: 'Car payment', kind: 'monthly', amountCents: -60_000, date: '2026-10-15', ...patch });
const compare = (items: WhatIfItem[], today = TODAY, months = 6) => {
  const analysis = analyzeHistory({ accounts: [checking(today)], transactions: [], rules: [paycheck, rent], exceptions: [], today });
  const plan = projectPlan(analysis, { months });
  const withIt = projectPlan(analysis, { months, withOverdue: false, whatIf: whatIfRules(items, 1) });
  return { plan, withIt, comparison: compareWhatIf(plan.forecast, withIt.forecast) };
};

describe('what-if rules', () => {
  test('a monthly one repeats on its day from its start; a one-time one happens once', () => {
    const [monthly, once] = whatIfRules([item({}), item({ id: 'b', kind: 'once', label: ' Repair ', amountCents: -200_000, date: '2027-03-10' })], 7);
    expect(monthly).toMatchObject({ accountId: 7, description: 'Car payment', amountCents: -60_000, frequency: { kind: 'monthlyDay', day: 15 }, startDate: '2026-10-15' });
    expect(monthly!.endDate).toBeUndefined();
    expect(once).toMatchObject({ description: 'Repair', amountCents: -200_000, startDate: '2027-03-10', endDate: '2027-03-10' });
    // Ids no saved rule (positive) or proposal (small negatives) uses, each its own.
    expect(monthly!.id).toBeLessThan(-1_000_000);
    expect(once!.id).not.toBe(monthly!.id);
  });
});

describe('the plan beside the plan with what-ifs', () => {
  test('a new monthly payment lowers each month-end by exactly what has gone out by then', () => {
    const { comparison } = compare([item({})]);
    // Sep (none yet), then Oct 15, Nov 15, Dec 15, Jan 15, Feb 15.
    expect(comparison.months.map((month) => month.differenceCents)).toEqual([0, -60_000, -120_000, -180_000, -240_000, -300_000]);
    expect(comparison.endDifferenceCents).toBe(-300_000);
  });

  test('a one-time purchase moves every later month-end by that amount, once', () => {
    const { comparison } = compare([item({ kind: 'once', amountCents: -200_000, date: '2026-11-20' })]);
    expect(comparison.months.map((month) => month.differenceCents)).toEqual([0, 0, -200_000, -200_000, -200_000, -200_000]);
  });

  test('money in counts the other way, and several add up', () => {
    const { comparison } = compare([item({}), item({ id: 'b', label: 'Side job', amountCents: 25_000, date: '2026-10-01' })]);
    expect(comparison.months.map((month) => month.differenceCents)).toEqual([0, -35_000, -70_000, -105_000, -140_000, -175_000]);
  });

  test('the low point is found again with the what-ifs in it', () => {
    const { comparison } = compare([item({ kind: 'once', amountCents: -450_000, date: '2026-09-28' })]);
    expect(comparison.low.balanceCents).toBeGreaterThan(0);
    // $5,000 − $4,500 on the 28th: the first day at the lowest balance.
    expect(comparison.lowWith).toEqual({ date: '2026-09-28', balanceCents: 50_000 });
  });

  test('the plan itself is untouched: nothing but the comparison changes', () => {
    const { plan, withIt } = compare([item({})]);
    const again = compare([]);
    expect(plan.forecast).toEqual(again.plan.forecast);
    expect(again.comparison.months.every((month) => month.differenceCents === 0)).toBe(true);
    // The pretend payment is projected, never taken for a bill that could be late.
    expect(withIt.overdue).toEqual([]);
    expect(withIt.detected).toEqual(plan.detected);
  });

  test('on every day of a year: six months of a payment starting tomorrow differ by a whole number of payments', () => {
    for (let offset = 0; offset < 366; offset += 1) {
      const today = addDaysISO('2026-01-01', offset);
      const { comparison } = compare([item({ date: addDaysISO(today, 1) })], today);
      const steps = comparison.months.map((month) => month.differenceCents / -60_000);
      expect(steps.every((count) => Number.isInteger(count) && count >= 0), today).toBe(true);
      // Never fewer as the months go on, and one payment a month at most.
      steps.forEach((count, i) => i > 0 && expect(count - steps[i - 1]!, today).toBeLessThanOrEqual(1));
      steps.forEach((count, i) => i > 0 && expect(count, today).toBeGreaterThanOrEqual(steps[i - 1]!));
      expect(steps[steps.length - 1], today).toBeGreaterThanOrEqual(5);
    }
  });
});
