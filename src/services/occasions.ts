import type { ISODate, OccasionPlan, RecurringRule } from '../types';
import { addDaysISO, daysBetween, daysInMonthOf } from './dateUtils';
import { scheduleBetween } from './recurrence';

/**
 * Occasions — birthdays, anniversaries — are yearly planned spending. Each is
 * a recurring rule marked `purpose: 'occasion'`, so the calendar, forecast
 * and safe to spend project it on its day like any other rule; what makes it
 * different (no payee, never overdue, no "bill due" email, counted once) is
 * decided by that mark. This module is the rest: making one, reading its
 * date back, and when to set its money aside.
 */

export const isOccasion = (rule: Pick<RecurringRule, 'purpose'>): boolean => rule.purpose === 'occasion';

/**
 * Planned spending, not a bill: an occasion or a savings goal (services/goals.ts).
 * Everything that assumes a payee — payment matching, overdue, "due tomorrow",
 * the Recurring dialog — skips these.
 */
export const isPlanned = (rule: Pick<RecurringRule, 'purpose'>): boolean => rule.purpose === 'occasion' || rule.purpose === 'goal';

const pad = (n: number) => String(n).padStart(2, '0');

export interface OccasionInput {
  name: string;
  /** 1–12 */
  month: number;
  /** 1–31; a day a month lacks falls on its last day (Feb 29 → Feb 28 most years). */
  day: number;
  budgetCents: number;
  /** The account the money is spent from. */
  accountId: number;
}

/** The saved rule an occasion is: yearly on its day, spending its budget from its account. */
export function occasionRule(input: OccasionInput, today: ISODate): Omit<RecurringRule, 'id' | 'createdAt'> {
  const year = today.slice(0, 4);
  const monthStart = `${year}-${pad(input.month)}-01`;
  return {
    accountId: input.accountId,
    description: input.name.trim(),
    amountCents: -Math.abs(input.budgetCents),
    frequency: { kind: 'everyNMonths', months: 12, day: input.day },
    // In phase by month; the year does not matter (projections only ever look ahead of today).
    startDate: `${year}-${pad(input.month)}-${pad(Math.min(input.day, daysInMonthOf(monthStart)))}`,
    purpose: 'occasion',
  };
}

/** An occasion rule's month and day, as entered. */
export function occasionDay(rule: RecurringRule): { month: number; day: number } {
  const day = rule.frequency.kind === 'everyNMonths' ? rule.frequency.day : Number(rule.startDate.slice(8, 10));
  return { month: Number(rule.startDate.slice(5, 7)), day };
}

/**
 * What the occasions dated within [from, to] were planned to cost. The forecast
 * takes this out of the everyday-spending average for the same stretch: that
 * money was spent around the occasion and is already in the history, and the
 * occasion is projected on its own day — so it counts once.
 */
export function occasionSpendWithin(rules: RecurringRule[], from: ISODate, to: ISODate): number {
  return rules.filter(isOccasion).reduce((sum, rule) => sum + scheduleBetween(rule, from, to).length * Math.abs(rule.amountCents), 0);
}

/** An occasion's money goes aside at the latest in the month before it, and at the earliest this many months before. */
export const MAX_LEAD_MONTHS = 6;

/** Month of the year (1–12), `back` months before `month`, wrapping round the year. */
const monthsBefore = (month: number, back: number) => ((((month - 1 - back) % 12) + 12) % 12) + 1;

/**
 * Which month of the year (1–12) each occasion's money goes aside. The month
 * before it, unless that month already carries more than an earlier one
 * would: then as far back as it takes (up to MAX_LEAD_MONTHS) to the month
 * with least set aside — so three July birthdays are funded in April, May and
 * June, not all in June. Occasions are placed latest in the year first, each
 * as close to its own date as the load allows. The dates alone decide it, not
 * today, so the plan is the same from one month to the next.
 */
export function fundingMonths(rules: RecurringRule[]): Map<number, number> {
  const occasions = rules
    .filter((rule): rule is RecurringRule & { id: number } => isOccasion(rule) && rule.id !== undefined)
    .map((rule) => ({ rule, ...occasionDay(rule) }))
    .sort((a, b) => b.month - a.month || b.day - a.day || a.rule.id - b.rule.id);
  const load = new Array<number>(13).fill(0);
  const assigned = new Map<number, number>();
  for (const { rule, month } of occasions) {
    let best = monthsBefore(month, 1);
    for (let back = 2; back <= MAX_LEAD_MONTHS; back += 1) {
      const candidate = monthsBefore(month, back);
      if (load[candidate]! < load[best]!) best = candidate;
    }
    load[best]! += Math.abs(rule.amountCents);
    assigned.set(rule.id, best);
  }
  return assigned;
}

const monthKey = (year: number, month: number) => `${year}-${pad(month)}`;

/**
 * Each occasion's next date, and when to set its money aside (see
 * fundingMonths). When that month has already gone by, the money is taken to
 * be set aside — unless the occasion was added after that month, when the
 * plan could not have been followed: then it is due this month. The schedule
 * groups what is still to set aside by month.
 */
export function planOccasions(rules: RecurringRule[], today: ISODate): OccasionPlan {
  const thisMonth = today.slice(0, 7);
  const assigned = fundingMonths(rules);
  const upcoming = rules
    .filter(isOccasion)
    .flatMap((rule) => {
      const date = rule.id === undefined ? undefined : scheduleBetween(rule, today, addDaysISO(today, 365))[0];
      if (date === undefined) return [];
      // The assigned month in the year before the occasion's own month.
      const fundingMonth = assigned.get(rule.id!)!;
      const year = Number(date.slice(0, 4));
      const planned = monthKey(fundingMonth < Number(date.slice(5, 7)) ? year : year - 1, fundingMonth);
      const passed = planned < thisMonth;
      const addedLater = rule.createdAt.slice(0, 7) > planned;
      return [
        {
          ruleId: rule.id!,
          name: rule.description,
          date,
          budgetCents: Math.abs(rule.amountCents),
          daysAway: daysBetween(today, date),
          accountId: rule.accountId,
          fundMonth: passed && addedLater ? thisMonth : planned,
          saved: passed && !addedLater,
        },
      ];
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));

  const byMonth = new Map<string, { month: string; cents: number; names: string[] }>();
  for (const item of upcoming) {
    if (item.saved) continue;
    const entry = byMonth.get(item.fundMonth) ?? { month: item.fundMonth, cents: 0, names: [] };
    entry.cents += item.budgetCents;
    entry.names.push(item.name);
    byMonth.set(item.fundMonth, entry);
  }
  return {
    upcoming,
    annualCents: upcoming.reduce((sum, item) => sum + item.budgetCents, 0),
    schedule: [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month)),
    thisMonthCents: byMonth.get(thisMonth)?.cents ?? 0,
  };
}
