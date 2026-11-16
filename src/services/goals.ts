import type { GoalPlan, ISODate, RecurringRule } from '../types';
import { daysBetween } from './dateUtils';

/**
 * Savings goals — "$3,000 for a trip by June". Each is a recurring rule
 * marked `purpose: 'goal'` that happens ONCE, on its target date (it starts
 * and ends that day), so the calendar and the forecast show the money going
 * out then like any other planned spending, and a goal the plan can't afford
 * shows up as a low point months ahead.
 *
 * Getting there is the other half: the target is spread evenly over the
 * months from the one the goal was made in to the one before its date
 * (`planGoals`). Each month's share is taken to be set aside once that month
 * has begun — the app can't see envelopes — and safe to spend holds that
 * much back (`goalsReservedCents`), so money meant for June isn't "safe" in
 * March. The dates alone decide the shares, never today, so the plan doesn't
 * reshuffle from month to month.
 *
 * Like an occasion, a goal is not a bill: no payee, never overdue, never
 * "due tomorrow" (`isPlanned` in services/occasions.ts).
 */

export const isGoal = (rule: Pick<RecurringRule, 'purpose'>): boolean => rule.purpose === 'goal';

export interface GoalInput {
  name: string;
  targetCents: number;
  /** The day the money is needed. */
  date: ISODate;
  /** The account the money is kept in and spent from. */
  accountId: number;
}

/** The saved rule a goal is: its target going out once, on its date. */
export function goalRule(input: GoalInput): Omit<RecurringRule, 'id' | 'createdAt'> {
  return {
    accountId: input.accountId,
    description: input.name.trim(),
    amountCents: -Math.abs(input.targetCents),
    // Once: the yearly rhythm never comes round again, because the rule ends the day it starts.
    frequency: { kind: 'everyNMonths', months: 12, day: Number(input.date.slice(8, 10)) },
    startDate: input.date,
    endDate: input.date,
    purpose: 'goal',
  };
}

const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
const monthOfIndex = (index: number) => `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;

/**
 * The months ("YYYY-MM") a goal's money goes aside, and how much in each:
 * from the month it was made to the month before its date — or just the
 * date's own month, when it was made that late. The shares add up to the
 * target exactly (the first months carry the odd cents).
 */
export function goalShares(rule: RecurringRule, today: ISODate): { month: string; cents: number }[] {
  const target = Math.abs(rule.amountCents);
  const dateMonth = monthIndex(rule.startDate.slice(0, 7));
  // A rule without a creation time (never the case once saved) counts from this month.
  const madeMonth = monthIndex((rule.createdAt || today).slice(0, 7));
  const first = Math.min(madeMonth, dateMonth);
  const last = Math.max(first, dateMonth - 1);
  const count = last - first + 1;
  const base = Math.floor(target / count);
  const extra = target - base * count;
  return Array.from({ length: count }, (_, i) => ({ month: monthOfIndex(first + i), cents: base + (i < extra ? 1 : 0) }));
}

/** Each goal with where its saving stands by the plan; goals still ahead first, soonest first, then the ones whose day has come. */
export function planGoals(rules: RecurringRule[], today: ISODate): GoalPlan {
  const thisMonth = today.slice(0, 7);
  const goals = rules
    .filter((rule): rule is RecurringRule & { id: number } => isGoal(rule) && rule.id !== undefined)
    .map((rule) => {
      const shares = goalShares(rule, today);
      const past = rule.startDate < today;
      const thisMonthCents = past ? 0 : (shares.find((share) => share.month === thisMonth)?.cents ?? 0);
      const asideCents = shares.filter((share) => share.month <= thisMonth).reduce((sum, share) => sum + share.cents, 0);
      return {
        ruleId: rule.id,
        name: rule.description,
        date: rule.startDate,
        targetCents: Math.abs(rule.amountCents),
        accountId: rule.accountId,
        daysAway: daysBetween(today, rule.startDate),
        past,
        thisMonthCents,
        asideCents,
        monthsLeft: shares.filter((share) => share.month > thisMonth).length,
      };
    })
    .sort((a, b) => Number(a.past) - Number(b.past) || a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  const ahead = goals.filter((goal) => !goal.past);
  return {
    goals,
    thisMonthCents: ahead.reduce((sum, goal) => sum + goal.thisMonthCents, 0),
    asideCents: ahead.reduce((sum, goal) => sum + goal.asideCents, 0),
    targetCents: ahead.reduce((sum, goal) => sum + goal.targetCents, 0),
  };
}

/**
 * What should be sitting aside for goals today, in these accounts: every
 * share through this month, for goals dated after `after` (a goal due on or
 * before it is already in the balances being judged, as money going out).
 */
export function goalsReservedCents(rules: RecurringRule[], today: ISODate, accountIds: ReadonlySet<number>, after: ISODate): number {
  return planGoals(rules, today)
    .goals.filter((goal) => !goal.past && goal.date > after && accountIds.has(goal.accountId))
    .reduce((sum, goal) => sum + goal.asideCents, 0);
}

/** What the goals dated within [from, to] were planned to cost (the forecast takes it out of the everyday average: counted once). */
export function goalSpendWithin(rules: RecurringRule[], from: ISODate, to: ISODate): number {
  return rules.filter((rule) => isGoal(rule) && rule.startDate >= from && rule.startDate <= to).reduce((sum, rule) => sum + Math.abs(rule.amountCents), 0);
}
