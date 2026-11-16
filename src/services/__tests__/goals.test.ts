import { describe, expect, test } from 'vitest';
import type { Account, RecurringRule } from '../../types';
import { addDaysISO, addMonthsISO } from '../dateUtils';
import { goalRule, goalShares, goalSpendWithin, goalsReservedCents, isGoal, planGoals } from '../goals';
import { findOverdue } from '../overdue';
import { analyzeHistory, projectPlan } from '../planForecast';
import { projectFutureOccurrences } from '../recurrence';
import { safeToSpend } from '../safeToSpend';

const TODAY = '2026-09-24';
let nextId = 1;
/** A goal as saved: made in `made` ("YYYY-MM"), needed on `date`. */
const goal = (name: string, targetCents: number, date: string, made = '2026-09', accountId = 1): RecurringRule => ({
  ...goalRule({ name, targetCents, date, accountId }),
  id: nextId++,
  createdAt: `${made}-10T12:00:00.000Z`,
});
const account = (id: number, balance: number, kind?: Account['kind']): Account => ({
  id, name: `A${id}`, startingBalanceCents: balance, startingBalanceDate: TODAY, createdAt: '', ...(kind && { kind }),
});

describe('a goal is one planned purchase on its date', () => {
  test('the rule: the target going out once, on the day, from its account', () => {
    const rule = goalRule({ name: '  Summer trip ', targetCents: 300_000, date: '2027-06-15', accountId: 4 });
    expect(rule).toMatchObject({ description: 'Summer trip', amountCents: -300_000, accountId: 4, startDate: '2027-06-15', endDate: '2027-06-15', purpose: 'goal' });
    expect(isGoal(rule)).toBe(true);
  });

  test('projected once — on its day, never again a year later', () => {
    const rule = goal('Summer trip', 300_000, '2027-06-15');
    const dates = projectFutureOccurrences([rule], [], TODAY, TODAY, '2030-12-31').map((occurrence) => occurrence.date);
    expect(dates).toEqual(['2027-06-15']);
  });

  test('on every day of a year: a goal 200 days out is projected exactly once, on its day', () => {
    for (let offset = 0; offset < 366; offset += 1) {
      const today = addDaysISO('2026-01-01', offset);
      const date = addDaysISO(today, 200);
      const dates = projectFutureOccurrences([goal('Trip', 100_000, date)], [], today, today, addDaysISO(today, 900)).map((occurrence) => occurrence.date);
      expect(dates, today).toEqual([date]);
    }
  });

  test('the forecast shows the money going out that month; it is never overdue and never a bill', () => {
    const rule = goal('Summer trip', 300_000, '2026-11-15');
    const input = { accounts: [account(1, 500_000)], transactions: [], rules: [rule], exceptions: [], today: TODAY };
    const { forecast } = projectPlan(analyzeHistory(input), { months: 3 });
    expect(forecast.occurrences.filter((occurrence) => occurrence.ruleId === rule.id).map((occurrence) => [occurrence.date, occurrence.amountCents])).toEqual([['2026-11-15', -300_000]]);
    // Once its day has gone by with no "payment", nothing calls it late.
    const later = { ...input, today: '2026-12-20' };
    expect(findOverdue({ rules: [rule], detected: [], transactions: [], exceptions: [], today: later.today })).toEqual([]);
  });
});

describe('the shares: what to set aside each month', () => {
  test('spread evenly from the month it was made to the month before its date, adding up to the target exactly', () => {
    const shares = goalShares(goal('Trip', 100_000, '2026-12-15', '2026-09'), TODAY);
    expect(shares).toEqual([
      { month: '2026-09', cents: 33_334 },
      { month: '2026-10', cents: 33_333 },
      { month: '2026-11', cents: 33_333 },
    ]);
  });

  test('made in the month it is needed: all of it this month', () => {
    expect(goalShares(goal('New tyres', 60_000, '2026-09-29', '2026-09'), TODAY)).toEqual([{ month: '2026-09', cents: 60_000 }]);
  });

  test('across a year end, and for any target and length, the shares sum to the target', () => {
    expect(goalShares(goal('Trip', 100_000, '2027-02-10', '2026-11'), TODAY).map((share) => share.month)).toEqual(['2026-11', '2026-12', '2027-01']);
    for (const cents of [1, 99, 100_001, 299_999, 1_234_567]) {
      for (let months = 1; months <= 40; months += 7) {
        const shares = goalShares(goal('Any', cents, addMonthsISO('2026-09-15', months), '2026-09'), TODAY);
        expect(shares).toHaveLength(months);
        expect(shares.reduce((sum, share) => sum + share.cents, 0)).toBe(cents);
      }
    }
  });

  test('the dates decide it, not today: the plan reads the same from one month to the next', () => {
    const rule = goal('Trip', 100_000, '2026-12-15', '2026-09');
    expect(goalShares(rule, '2026-09-24')).toEqual(goalShares(rule, '2026-11-02'));
  });
});

describe('planGoals', () => {
  test('where each goal stands by its plan: this month, aside so far, months left', () => {
    const plan = planGoals([goal('Trip', 100_000, '2026-12-15', '2026-08'), goal('Sofa', 90_000, '2027-03-01', '2026-09')], TODAY);
    expect(plan.goals.map((item) => item.name)).toEqual(['Trip', 'Sofa']);
    // Trip: Aug–Nov, $250 a month; August and September have begun.
    expect(plan.goals[0]).toMatchObject({ thisMonthCents: 25_000, asideCents: 50_000, monthsLeft: 2, past: false, daysAway: 82 });
    // Sofa: Sep–Feb, $150 a month.
    expect(plan.goals[1]).toMatchObject({ thisMonthCents: 15_000, asideCents: 15_000, monthsLeft: 5 });
    expect(plan).toMatchObject({ thisMonthCents: 40_000, asideCents: 65_000, targetCents: 190_000 });
  });

  test('a goal whose day has gone by is listed last and asks for nothing', () => {
    const plan = planGoals([goal('Old trip', 100_000, '2026-09-01', '2026-06'), goal('Sofa', 90_000, '2027-03-01', '2026-09')], TODAY);
    expect(plan.goals.map((item) => [item.name, item.past])).toEqual([['Sofa', false], ['Old trip', true]]);
    expect(plan.goals[1]).toMatchObject({ thisMonthCents: 0 });
    expect(plan).toMatchObject({ thisMonthCents: 15_000, asideCents: 15_000, targetCents: 90_000 });
  });

  test('the month before its date is the last share: nothing more is due in the month itself', () => {
    const plan = planGoals([goal('Trip', 100_000, '2026-09-28', '2026-07')], TODAY);
    expect(plan.goals[0]).toMatchObject({ thisMonthCents: 0, asideCents: 100_000, monthsLeft: 0 });
  });
});

describe('safe to spend holds goal money back', () => {
  const run = (rules: RecurringRule[], accounts = [account(1, 300_000)], accountIds?: Set<number>) =>
    safeToSpend({ accounts, transactions: [], rules, exceptions: [], today: TODAY, thresholdCents: 10_000, accountIds });
  const paycheck: RecurringRule = { id: 900, accountId: 1, description: 'Paycheck', amountCents: 250_000, category: 'Income', frequency: { kind: 'monthlyDay', day: 1 }, startDate: '2026-01-01', createdAt: '' };

  test('the shares through this month are not spare', () => {
    expect(run([paycheck])).toMatchObject({ amountCents: 290_000 });
    const withGoal = run([paycheck, goal('Trip', 100_000, '2026-12-15', '2026-08')]);
    // $500 aside by the plan (August and September).
    expect(withGoal).toMatchObject({ amountCents: 240_000, reservedCents: 50_000 });
  });

  test('a goal due before payday is already in the balance: counted once, not held back as well', () => {
    const soon = run([paycheck, goal('New tyres', 60_000, '2026-09-28', '2026-09')]);
    expect(soon).toMatchObject({ amountCents: 230_000, lowDate: '2026-09-28', lowBalanceCents: 240_000 });
    expect(soon.reservedCents).toBeUndefined();
  });

  test('only goals kept in the accounts in view; never below zero', () => {
    const accounts = [account(1, 300_000), account(2, 800_000)];
    const rules = [paycheck, goal('Trip', 100_000, '2026-12-15', '2026-08', 2)];
    expect(run(rules, accounts, new Set([1])).reservedCents).toBeUndefined();
    expect(run(rules, accounts, new Set([2]))).toMatchObject({ reservedCents: 50_000 });
    expect(run([paycheck, goal('House', 90_000_000, '2026-12-15', '2026-08')])).toMatchObject({ amountCents: 0 });
    expect(goalsReservedCents(rules, TODAY, new Set([1, 2]), TODAY)).toBe(50_000);
  });
});

test('what a goal cost comes out of the everyday average for the stretch it fell in — once, not every year', () => {
  const rules = [goal('Old trip', 100_000, '2026-08-20', '2026-05'), goal('Sofa', 90_000, '2027-03-01')];
  expect(goalSpendWithin(rules, '2026-06-27', TODAY)).toBe(100_000);
  expect(goalSpendWithin(rules, '2027-06-27', '2027-09-24')).toBe(0);
});
