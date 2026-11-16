import { describe, expect, test } from 'vitest';
import type { Account, AlertSettings, EnrichedTransaction, RecurringRule } from '../../types';
import { buildDigest, DEFAULT_ALERT_SETTINGS } from '../alerts';
import { addDaysISO } from '../dateUtils';
import { occasionRule } from '../occasions';
import { findOverdue } from '../overdue';
import { nameTransactions } from '../merchantTotals';
import { createPaymentMatcher } from '../paymentMatch';
import { analyzeHistory, projectPlan } from '../planForecast';
import { projectFutureOccurrences } from '../recurrence';

// A fixed day (a Monday, so the weekly summary is built), so nothing depends on the real date.
const TODAY = '2026-09-28';
const checking: Account = { id: 1, name: 'Checking', kind: 'deposit', startingBalanceCents: 500_000, startingBalanceDate: TODAY, createdAt: '' };

let nextId = 1;
const occasion = (name: string, date: string, budgetCents = 30_000): RecurringRule => ({
  id: nextId++,
  ...occasionRule({ name, month: Number(date.slice(5, 7)), day: Number(date.slice(8, 10)), budgetCents, accountId: 1 }, TODAY),
  createdAt: '',
});
const spend = (date: string, description: string, amountCents: number, category = 'Shopping'): EnrichedTransaction => ({
  id: nextId++,
  accountId: 1,
  date,
  description,
  amountCents,
  source: 'simplefin',
  createdAt: '',
  effectiveCategory: category,
});

describe('occasions in the forecast', () => {
  test('projected on their day, and counted once: taken out of the everyday average for the stretch they fell in', () => {
    // $900 of everyday spending over the last 90 days, one $300 birthday among it.
    const history = [spend('2026-07-10', 'TOY STORE', -30_000), spend('2026-08-10', 'GROCER', -30_000), spend('2026-09-10', 'GROCER', -30_000)];
    const birthday = occasion("Sam's birthday", '2026-08-12');
    const upcoming = occasion('Anniversary', '2026-10-15');
    const input = { accounts: [checking], transactions: history, rules: [birthday, upcoming], exceptions: [], today: TODAY };
    const plan = projectPlan(analyzeHistory(input), { months: 2 });
    // Without occasions: $900 / 3 = $300 a month. The August birthday ($300) was already in it: $600 / 3.
    expect(plan.irregular.spendCentsPerMonth).toBe(20_000);
    expect(plan.forecast.occurrences.filter((o) => o.description === 'Anniversary').map((o) => o.date)).toEqual(['2026-10-15']);
    const without = projectPlan(analyzeHistory({ ...input, rules: [] }), { months: 2 });
    expect(without.irregular.spendCentsPerMonth).toBe(30_000);
  });

  test('never taken below nothing', () => {
    const rules = [occasion('A', '2026-08-01', 100_000)];
    const plan = projectPlan(analyzeHistory({ accounts: [checking], transactions: [spend('2026-08-02', 'CAKE SHOP', -5_000)], rules, exceptions: [], today: TODAY }), { months: 1 });
    expect(plan.irregular.spendCentsPerMonth).toBe(0);
  });
});

describe('an occasion is not a bill', () => {
  test('no payee is linked, and a same-size purchase before it does not "pay" it', () => {
    const birthday = occasion("Sam's birthday", '2026-10-03');
    // Last year's gift and a $300 purchase this week: both line up with the occasion's dates and size.
    const history = nameTransactions([spend('2025-10-03', "SAM'S BIRTHDAY GIFTS", -30_000), spend('2026-09-27', 'BIG STORE', -30_000)]);
    const matcher = createPaymentMatcher({ rules: [birthday], transactions: history, today: TODAY });
    expect(matcher.seriesOf(birthday.id!)).toBeUndefined();
    expect(matcher.paymentsOf(birthday)).toEqual([]);
    const occurrences = projectFutureOccurrences([birthday], [], TODAY, TODAY, addDaysISO(TODAY, 30));
    expect(matcher.reconcile(occurrences)).toEqual(occurrences);
  });

  test('never overdue', () => {
    const passed = occasion("Sam's birthday", '2026-09-20');
    expect(findOverdue({ rules: [passed], exceptions: [], detected: [], transactions: [spend('2026-06-01', 'GROCER', -5_000)], today: TODAY })).toEqual([]);
  });

  test('no "due tomorrow" email, and not among the week\'s bills', () => {
    const settings: AlertSettings = { ...DEFAULT_ALERT_SETTINGS, enabled: true };
    const tomorrow = occasion("Sam's birthday", addDaysISO(TODAY, 1));
    const rent: RecurringRule = { id: nextId++, accountId: 1, description: 'Rent', amountCents: -100_000, frequency: { kind: 'monthlyDay', day: 29 }, startDate: '2026-01-29', createdAt: '' };
    const { alerts, weekly } = buildDigest({ accounts: [checking], transactions: [], rules: [tomorrow, rent], exceptions: [], today: TODAY, thresholdCents: 10_000, settings });
    expect(alerts.map((alert) => alert.title)).toEqual(['Rent is due tomorrow — $1,000.00']);
    expect(weekly?.billsNextWeek.map((bill) => bill.description)).toEqual(['Rent']);
  });
});
