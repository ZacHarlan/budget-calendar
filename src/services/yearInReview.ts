import type { AiAggregates, ISODate, NetWorthPoint, YearInReview } from '../types';
import { netWorthChangeBetween } from './netWorth';

/**
 * The year in review: one page of what a year came to. It computes nothing
 * new about money — the totals are the Reports summary for the year (the
 * same live aggregates Reports → Spending shows, so the two can't disagree),
 * and what's held and owed are the net worth months. This module only lines
 * them up: the year beside the one before, the categories that moved, the
 * best and the dearest month, and where net worth and debt started and ended.
 *
 * A year still under way is compared with the SAME DAYS of the year before
 * (the caller asks for that stretch), never with a whole year. And a
 * comparison the history can't support is left out, not guessed: the year
 * before only counts when the history reaches back to its first month.
 */

/** The stretch a year covers: all of it, or through today for the year under way (nothing for a year not begun). */
export function yearPeriod(year: number, today: ISODate): { start: ISODate; end: ISODate; partial: boolean } {
  const end = `${year}-12-31`;
  const partial = today < end;
  return { start: `${year}-01-01`, end: partial ? today : end, partial };
}

/** The same stretch a year earlier (Feb 29 falls back to Feb 28). */
export function previousPeriod(period: { start: ISODate; end: ISODate }): { start: ISODate; end: ISODate } {
  const back = (date: ISODate) => {
    const year = Number(date.slice(0, 4)) - 1;
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return `${year}${date.slice(4) === '-02-29' && !leap ? '-02-28' : date.slice(4)}`;
  };
  return { start: back(period.start), end: back(period.end) };
}

/** The years there is history for, newest first (from the net worth months; this year always, once there is any). */
export function yearsWithHistory(points: NetWorthPoint[], today: ISODate): number[] {
  const thisYear = Number(today.slice(0, 4));
  const first = points[0] ? Number(points[0].month.slice(0, 4)) : thisYear;
  return Array.from({ length: thisYear - first + 1 }, (_, i) => thisYear - i);
}

const CATEGORY_ROWS = 8;
const STORE_ROWS = 5;
const PURCHASE_ROWS = 3;

export function buildYearInReview(input: {
  year: number;
  today: ISODate;
  /** The Reports summary for the year (through today when it is under way). */
  totals: AiAggregates;
  /** The same stretch a year earlier; null when it wasn't loaded. */
  before: AiAggregates | null;
  /** Every net worth month there is (all accounts). */
  worth: NetWorthPoint[];
}): YearInReview {
  const { year, today, totals, before, worth } = input;
  const period = yearPeriod(year, today);
  // The year before only counts when the history was already running at its start.
  const comparable = before !== null && worth[0] !== undefined && worth[0].month <= `${year - 1}-01` && before.transactionCount > 0;
  const previous = comparable ? before : null;

  const beforeByCategory = new Map((previous?.byCategory ?? []).map((row) => [row.category, row.spentCents]));
  const spent = totals.byCategory.filter((row) => row.spentCents > 0);
  const categories = spent.slice(0, CATEGORY_ROWS).map((row) => ({
    category: row.category,
    spentCents: row.spentCents,
    ...(previous && { beforeCents: beforeByCategory.get(row.category) ?? 0 }),
  }));
  const restCents = spent.slice(CATEGORY_ROWS).reduce((sum, row) => sum + row.spentCents, 0);

  const months = totals.byMonth.map((month) => ({ ...month, keptCents: month.incomeCents - month.spendingCents }));
  // A month still under way can't be the best or the dearest of the year.
  const whole = months.filter((month) => month.month < today.slice(0, 7));
  const pick = (better: (a: (typeof months)[number], b: (typeof months)[number]) => boolean) =>
    whole.length < 2 ? undefined : whole.reduce((best, month) => (better(month, best) ? month : best));
  const bestMonth = pick((a, b) => a.keptCents > b.keptCents);
  const dearestMonth = pick((a, b) => a.spendingCents > b.spendingCents);

  const lastMonth = period.end.slice(0, 7);
  const change = netWorthChangeBetween(worth, `${year - 1}-12`, lastMonth);

  return {
    year,
    periodStart: period.start,
    periodEnd: period.end,
    partial: period.partial,
    hasData: totals.transactionCount > 0,
    incomeCents: totals.incomeCents,
    spendingCents: totals.spendingCents,
    keptCents: totals.incomeCents - totals.spendingCents,
    ...(totals.incomeCents > 0 && { keptShare: ((totals.incomeCents - totals.spendingCents) / totals.incomeCents) * 100 }),
    feesCents: totals.feesCents,
    ...(previous && {
      before: { incomeCents: previous.incomeCents, spendingCents: previous.spendingCents, keptCents: previous.incomeCents - previous.spendingCents },
    }),
    categories,
    restCents,
    months,
    ...(bestMonth && { bestMonth: { month: bestMonth.month, keptCents: bestMonth.keptCents } }),
    ...(dearestMonth && { dearestMonth: { month: dearestMonth.month, spendingCents: dearestMonth.spendingCents } }),
    stores: totals.topMerchants.slice(0, STORE_ROWS).map(({ merchant, spentCents, count }) => ({ merchant, spentCents, count })),
    purchases: totals.largest.slice(0, PURCHASE_ROWS).map(({ date, merchant, amountCents }) => ({ date, merchant, cents: -amountCents })),
    ...(change && { worth: change }),
  };
}
