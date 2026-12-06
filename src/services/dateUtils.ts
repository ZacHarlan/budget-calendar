import {
  addMonths,
  endOfMonth,
  endOfWeek,
  format,
  getDaysInMonth,
  getISOWeek,
  getISOWeekYear,
  parse,
  startOfMonth,
  startOfWeek,
} from 'date-fns';
import type { ISODate } from '../types';

/**
 * Date helpers. Dates cross layer boundaries only as "YYYY-MM-DD" strings.
 * Date objects are constructed locally (never from UTC timestamps) so a
 * calendar day never drifts across a timezone boundary.
 */

export function toISODate(date: Date): ISODate {
  return format(date, 'yyyy-MM-dd');
}

/** Parses "YYYY-MM-DD" into a local-time Date at midnight. */
export function fromISODate(iso: ISODate): Date {
  return parse(iso, 'yyyy-MM-dd', new Date(2000, 0, 1));
}

export function todayISO(): ISODate {
  return toISODate(new Date());
}

/**
 * Converts a bank's Unix-epoch-seconds timestamp to a calendar day. A value
 * at exactly 00:00 or 12:00 UTC is a date-only value in disguise (SimpleFIN
 * Bridge stamps `posted` at noon UTC) — reading it in local time can drift
 * it across a day boundary — so it takes its UTC date; any other instant is
 * a real moment and takes the local date.
 */
export function epochSecondsToISODate(epochSeconds: number): ISODate {
  const date = new Date(epochSeconds * 1000);
  return epochSeconds % 43_200 === 0 ? date.toISOString().slice(0, 10) : toISODate(date);
}

/** Local midnight of `iso` as Unix epoch seconds (for bank API date ranges). */
export function isoDateToEpochSeconds(iso: ISODate): number {
  return Math.floor(fromISODate(iso).getTime() / 1000);
}

/**
 * Days since 1970-01-01. Plain integer arithmetic on the calendar date, so
 * it is exact (no clock, no time zone) and cheap enough for tight loops.
 */
export function dayIndex(iso: ISODate): number {
  return Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 86_400_000;
}

/** The inverse of dayIndex. */
export function isoFromDayIndex(index: number): ISODate {
  return new Date(index * 86_400_000).toISOString().slice(0, 10);
}

export function addDaysISO(iso: ISODate, days: number): ISODate {
  // UTC here is calendar arithmetic, not a moment in time: the day number moves, nothing else.
  return new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)) + days)).toISOString().slice(0, 10);
}

export function addMonthsISO(iso: ISODate, months: number): ISODate {
  return toISODate(addMonths(fromISODate(iso), months));
}

export function daysBetween(fromIso: ISODate, toIso: ISODate): number {
  return dayIndex(toIso) - dayIndex(fromIso);
}

/** ISO 8601 week, e.g. "2026-W40" (weeks start on Monday). */
export function isoWeek(iso: ISODate): string {
  const date = fromISODate(iso);
  return `${getISOWeekYear(date)}-W${String(getISOWeek(date)).padStart(2, '0')}`;
}

export function daysInMonthOf(iso: ISODate): number {
  return getDaysInMonth(fromISODate(iso));
}

/** First day of the month containing `iso`. */
export function monthStartISO(iso: ISODate): ISODate {
  return toISODate(startOfMonth(fromISODate(iso)));
}

export function monthEndISO(iso: ISODate): ISODate {
  return toISODate(endOfMonth(fromISODate(iso)));
}

/** Start of the calendar grid (Sunday) for the month containing `iso`. */
export function gridStartISO(iso: ISODate): ISODate {
  return toISODate(startOfWeek(startOfMonth(fromISODate(iso)), { weekStartsOn: 0 }));
}

/** End of the calendar grid (Saturday) for the month containing `iso`. */
export function gridEndISO(iso: ISODate): ISODate {
  return toISODate(endOfWeek(endOfMonth(fromISODate(iso)), { weekStartsOn: 0 }));
}

/** Inclusive list of days from `start` to `end`. */
export function eachDayISO(start: ISODate, end: ISODate): ISODate[] {
  const days: ISODate[] = [];
  let cursor = start;
  while (cursor <= end) {
    days.push(cursor);
    cursor = addDaysISO(cursor, 1);
  }
  return days;
}

/** e.g. "July 2026" */
export function formatMonthYear(iso: ISODate): string {
  return format(fromISODate(iso), 'MMMM yyyy');
}

/** e.g. "Jan '27" — for chart axes. */
export function formatMonthShort(iso: ISODate): string {
  return format(fromISODate(iso), "MMM ''yy");
}

/** e.g. "Sun, Jul 13" */
export function formatDayLabel(iso: ISODate): string {
  return format(fromISODate(iso), 'EEE, MMM d');
}

/** e.g. "Jul 13" */
export function formatShortDate(iso: ISODate): string {
  return format(fromISODate(iso), 'MMM d');
}

/** e.g. "Monday, July" — said before a calendar day's own number, so screen readers hear "Monday, July 13". */
export function formatWeekdayMonth(iso: ISODate): string {
  return format(fromISODate(iso), 'EEEE, MMMM');
}

/** e.g. "July 13, 2026" */
export function formatFullDate(iso: ISODate): string {
  return format(fromISODate(iso), 'MMMM d, yyyy');
}

export function isValidISODate(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const parsed = fromISODate(iso);
  return !Number.isNaN(parsed.getTime()) && toISODate(parsed) === iso;
}
