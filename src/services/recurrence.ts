import type { Frequency, ISODate, Occurrence, RecurringException, RecurringRule } from '../types';
import {
  addDaysISO,
  addMonthsISO,
  daysBetween,
  daysInMonthOf,
  fromISODate,
  monthStartISO,
} from './dateUtils';

/**
 * Recurrence expansion. Rules are never materialized into the transactions
 * table — occurrences are generated on the fly for whatever window the UI
 * displays, then adjusted by stored exceptions (skip / override).
 */

/** Clamps a day-of-month to the month containing `monthStart` (day 31 → Apr 30, Feb 28/29). */
function clampedDayInMonth(monthStart: ISODate, day: number): ISODate {
  const clamped = Math.min(day, daysInMonthOf(monthStart));
  return addDaysISO(monthStart, clamped - 1);
}

/** The Nth (1-4 or last) given weekday of the month containing `monthStart`. */
function nthWeekdayInMonth(
  monthStart: ISODate,
  nth: 1 | 2 | 3 | 4 | 'last',
  weekday: number,
): ISODate {
  const daysInMonth = daysInMonthOf(monthStart);
  if (nth === 'last') {
    const lastDay = addDaysISO(monthStart, daysInMonth - 1);
    const lastWeekday = fromISODate(lastDay).getDay();
    const offset = (lastWeekday - weekday + 7) % 7;
    return addDaysISO(lastDay, -offset);
  }
  const firstWeekday = fromISODate(monthStart).getDay();
  const offset = (weekday - firstWeekday + 7) % 7;
  return addDaysISO(monthStart, offset + 7 * (nth - 1));
}

/** Months since year 0, so month arithmetic never touches a Date. */
const monthIndex = (iso: ISODate): number => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7)) - 1;

/** Months (as first-of-month dates) covering [start, end]. */
function monthsCovering(start: ISODate, end: ISODate): ISODate[] {
  const months: ISODate[] = [];
  let cursor = monthStartISO(start);
  while (cursor <= end) {
    months.push(cursor);
    cursor = addMonthsISO(cursor, 1);
  }
  return months;
}

/**
 * Raw rule-generated occurrence dates within [rangeStart, rangeEnd],
 * honoring the rule's own start/end dates. No exceptions applied.
 */
export function expandRuleDates(
  rule: RecurringRule,
  rangeStart: ISODate,
  rangeEnd: ISODate,
): ISODate[] {
  const windowStart = rule.startDate > rangeStart ? rule.startDate : rangeStart;
  const windowEnd = rule.endDate && rule.endDate < rangeEnd ? rule.endDate : rangeEnd;
  if (windowStart > windowEnd) return [];

  const freq = rule.frequency;
  const dates: ISODate[] = [];

  if (freq.kind === 'weekly') {
    const stepDays = 7 * freq.intervalWeeks;
    const gap = daysBetween(rule.startDate, windowStart);
    const firstN = gap <= 0 ? 0 : Math.ceil(gap / stepDays);
    let cursor = addDaysISO(rule.startDate, firstN * stepDays);
    while (cursor <= windowEnd) {
      dates.push(cursor);
      cursor = addDaysISO(cursor, stepDays);
    }
    return dates;
  }

  const candidatesForMonth = (monthStart: ISODate): ISODate[] => {
    switch (freq.kind) {
      case 'semimonthly':
        return [...freq.days]
          .sort((a, b) => a - b)
          .map((day) => clampedDayInMonth(monthStart, day));
      case 'monthlyDay':
        return [clampedDayInMonth(monthStart, freq.day)];
      case 'monthlyNthWeekday':
        return [nthWeekdayInMonth(monthStart, freq.nth, freq.weekday)];
      case 'everyNMonths': {
        // In phase with the start date's month: a March quarterly lands in Mar, Jun, Sep, Dec.
        const offset = monthIndex(monthStart) - monthIndex(rule.startDate);
        return offset % freq.months === 0 ? [clampedDayInMonth(monthStart, freq.day)] : [];
      }
    }
  };

  for (const monthStart of monthsCovering(windowStart, windowEnd)) {
    for (const date of candidatesForMonth(monthStart)) {
      if (date >= windowStart && date <= windowEnd) dates.push(date);
    }
  }
  return dates;
}

/** Roughly how many days apart a frequency's occurrences fall. */
export function cadenceDaysOf(frequency: Frequency): number {
  switch (frequency.kind) {
    case 'weekly':
      return 7 * frequency.intervalWeeks;
    case 'semimonthly':
      return 15;
    case 'everyNMonths':
      return 30 * frequency.months;
    default:
      return 30;
  }
}

/**
 * The rule's rhythm between two dates, carried past its start and end dates
 * in the same phase. It answers "when was the one before?" — including for
 * a rule created last week about a bill that has been paid for years.
 */
export function scheduleBetween(rule: RecurringRule, from: ISODate, to: ISODate): ISODate[] {
  let startDate = rule.startDate;
  if (from < startDate) {
    const frequency = rule.frequency;
    if (frequency.kind === 'weekly') {
      // Whole steps back, so the weekday and the fortnight stay in phase.
      const step = 7 * frequency.intervalWeeks;
      startDate = addDaysISO(startDate, -step * Math.ceil(daysBetween(from, startDate) / step));
    } else if (frequency.kind === 'everyNMonths') {
      // Whole cycles back, so a March quarterly stays Mar/Jun/Sep/Dec.
      const cycles = Math.ceil((monthIndex(startDate) - monthIndex(from) + 1) / frequency.months);
      startDate = addMonthsISO(startDate, -cycles * frequency.months);
    } else {
      // Day-of-month rhythms have no phase beyond the day itself.
      startDate = from;
    }
  }
  return expandRuleDates({ ...rule, startDate, endDate: undefined }, from, to);
}

/** The scheduled date before `date` in the rule's rhythm (see scheduleBetween). */
export function previousSlot(rule: RecurringRule, date: ISODate): ISODate | undefined {
  return scheduleBetween(rule, addDaysISO(date, -400), addDaysISO(date, -1)).at(-1);
}

/** The scheduled date after `date` in the rule's rhythm (see scheduleBetween). */
export function nextSlot(rule: RecurringRule, date: ISODate): ISODate | undefined {
  return scheduleBetween(rule, addDaysISO(date, 1), addDaysISO(date, 400))[0];
}

/**
 * Expands rules into concrete occurrences within [rangeStart, rangeEnd],
 * applying exceptions: 'skip' drops the occurrence, 'override' replaces its
 * fields (possibly moving its date). Overridden occurrences that move into
 * the range from just outside it are included; the raw scan window is
 * widened to catch them.
 */
export function expandOccurrences(
  rules: RecurringRule[],
  exceptions: RecurringException[],
  rangeStart: ISODate,
  rangeEnd: ISODate,
): Occurrence[] {
  const OVERRIDE_SLACK_DAYS = 45;
  const scanStart = addDaysISO(rangeStart, -OVERRIDE_SLACK_DAYS);
  const scanEnd = addDaysISO(rangeEnd, OVERRIDE_SLACK_DAYS);

  const exceptionsByKey = new Map<string, RecurringException>();
  for (const ex of exceptions) {
    exceptionsByKey.set(`${ex.ruleId}|${ex.originalDate}`, ex);
  }

  const occurrences: Occurrence[] = [];
  for (const rule of rules) {
    if (rule.id === undefined) continue;
    for (const originalDate of expandRuleDates(rule, scanStart, scanEnd)) {
      const exception = exceptionsByKey.get(`${rule.id}|${originalDate}`);
      if (exception?.kind === 'skip') continue;

      const override = exception?.kind === 'override' ? exception.override : undefined;
      const occurrence: Occurrence = {
        ruleId: rule.id,
        accountId: rule.accountId,
        date: override?.date ?? originalDate,
        originalDate,
        description: override?.description ?? rule.description,
        amountCents: override?.amountCents ?? rule.amountCents,
        category: override?.category ?? rule.category,
        isOverride: override !== undefined,
      };
      if (occurrence.date >= rangeStart && occurrence.date <= rangeEnd) {
        occurrences.push(occurrence);
      }
    }
  }
  occurrences.sort((a, b) => a.date.localeCompare(b.date));
  return occurrences;
}

/**
 * Occurrences to project onto the calendar: strictly after `today`, so
 * projections never double-count posted (imported/actual) transactions.
 */
export function projectFutureOccurrences(
  rules: RecurringRule[],
  exceptions: RecurringException[],
  today: ISODate,
  rangeStart: ISODate,
  rangeEnd: ISODate,
): Occurrence[] {
  const effectiveStart = rangeStart > today ? rangeStart : addDaysISO(today, 1);
  if (effectiveStart > rangeEnd) return [];
  return expandOccurrences(rules, exceptions, effectiveStart, rangeEnd);
}
