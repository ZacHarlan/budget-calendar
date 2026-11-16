import type { DetectedRecurring, EnrichedTransaction, Frequency, ISODate, IrregularEstimate, NamedTransaction } from '../types';
import { isInternalCategory } from './categories';
import { addDaysISO, dayIndex, daysBetween, isoFromDayIndex } from './dateUtils';
import { nameTransactions, seriesKeyOf } from './merchantTotals';
import { cadenceDaysOf } from './recurrence';

/**
 * Finds what repeats — paychecks as well as bills — by looking at what has
 * actually happened, and turns each one into a `RecurringRule` the existing
 * projection engine can expand. Nothing is saved: these are proposals for
 * the user to confirm, so a guess never silently becomes a prediction.
 *
 * A group qualifies when the same payee is seen at least three times, for
 * roughly the same amount, at a steady rhythm that maps onto one of the
 * app's frequencies — weekly up to yearly. Long cadences (every 2 months or
 * more) may qualify on two sightings, since a year of history holds only
 * one annual renewal; but only for bill-like categories, because two
 * similar grocery trips three months apart are a coincidence, not a
 * schedule. Such proposals are marked less certain.
 *
 * Days of the month are measured on the calendar, never averaged as
 * numbers: the 31st and the 1st are neighbours, so rent due on the 1st and
 * sometimes paid on the 30th is "the 1st", not the 16th.
 *
 * Pure: no I/O, and the same transactions always produce the same result.
 */

/** Amounts within this much of the median count as "the same charge". */
const AMOUNT_TOLERANCE = 0.15;
const MIN_OCCURRENCES = 3;
/** Two sightings are enough only for long cadences (see above). */
const MIN_OCCURRENCES_LONG = 2;
const LONG_CADENCE_DAYS = 55;
const MIN_CONFIDENCE = 0.5;
/** The most trust two sightings can earn: always shown as "less certain". */
const TWO_SIGHTING_CONFIDENCE_CAP = 0.7;
/** Every-two-weeks pay may drift off its grid by a holiday's day, on average. */
const BIWEEKLY_MAX_AVERAGE_DRIFT = 1;
/** Twice-a-month pay may land up to two days early (a weekend) on average. */
const TWICE_MONTHLY_MAX_AVERAGE_DRIFT = 2;

/** Where a two-sighting quarterly/annual pattern is believable. */
const LONG_CADENCE_CATEGORIES: ReadonlySet<string> = new Set([
  'Income', 'Housing', 'Utilities', 'Phone & Internet', 'Insurance', 'Healthcare', 'Subscriptions & Streaming',
  'Education & Childcare', 'Giving', 'Fitness', 'Taxes', 'Auto & Transportation', 'Fees & Interest', 'Pets',
]);

const LONG_CADENCES: { min: number; max: number; months: 2 | 3 | 6 | 12; label: string }[] = [
  { min: 55, max: 66, months: 2, label: 'every 2 months' },
  { min: 84, max: 97, months: 3, label: 'quarterly' },
  { min: 172, max: 192, months: 6, label: 'twice a year' },
  { min: 350, max: 380, months: 12, label: 'yearly' },
];

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
};

const ordinal = (day: number): string => {
  const suffix = day % 100 >= 11 && day % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][day % 10] ?? 'th';
  return `${day}${suffix}`;
};

// ---------------------------------------------------------------------------
// Days of the month, measured on the calendar
// ---------------------------------------------------------------------------

/** A payment date with the months either side of it, pre-computed for fast slot arithmetic. */
interface PaymentDate {
  index: number;
  /** Day index of the 1st of the previous, same and next month, and their lengths. */
  months: { start: number; length: number }[];
}

function paymentDate(date: ISODate): PaymentDate {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7)) - 1;
  return {
    index: dayIndex(date),
    months: [-1, 0, 1].map((shift) => ({
      start: Date.UTC(year, month + shift, 1) / 86_400_000,
      length: new Date(Date.UTC(year, month + shift + 1, 0)).getUTCDate(),
    })),
  };
}

/** 0 = Sunday … 6 = Saturday, for a day index (1970-01-01 was a Thursday). */
const weekdayOf = (index: number): number => (((index % 7) + 7 + 4) % 7);

/**
 * The dates a payment scheduled on `slot` may really land on: the day
 * itself, or — when it falls on a weekend — the business day either side.
 * Payroll and autopay move to a weekday; that is not drift.
 */
function landingDays(slot: number): number[] {
  const weekday = weekdayOf(slot);
  if (weekday === 6) return [slot, slot - 1, slot + 2];
  if (weekday === 0) return [slot, slot - 2, slot + 1];
  return [slot];
}

/**
 * Signed days from a payment to the nearest date that is `day` of some
 * month (clamped to short months: the "31st" of April is the 30th), where a
 * weekend day may land on the business day before or after it. Positive:
 * the payment came early. Ties go to the later date — payments run early far
 * more often than late.
 */
function offsetToDay(date: PaymentDate, day: number): number {
  let best = Number.POSITIVE_INFINITY;
  for (const month of date.months) {
    for (const landing of landingDays(month.start + Math.min(day, month.length) - 1)) {
      const offset = landing - date.index;
      if (Math.abs(offset) < Math.abs(best) || (Math.abs(offset) === Math.abs(best) && offset > best)) best = offset;
    }
  }
  return best;
}

/** How far a set of payments sits from a set of days (each payment to its nearest), and how many came late. */
function fitDays(dates: PaymentDate[], days: number[]): { drift: number; late: number } {
  let drift = 0;
  let late = 0;
  for (const date of dates) {
    let nearest = Number.POSITIVE_INFINITY;
    for (const day of days) {
      const offset = offsetToDay(date, day);
      if (Math.abs(offset) < Math.abs(nearest) || (Math.abs(offset) === Math.abs(nearest) && offset > nearest)) nearest = offset;
    }
    drift += Math.abs(nearest);
    if (nearest < 0) late += 1;
  }
  return { drift, late };
}

const better = (a: { drift: number; late: number }, b: { drift: number; late: number }) => a.drift < b.drift || (a.drift === b.drift && a.late < b.late);

/** The day of the month a set of payments is for. */
function bestMonthDay(dates: PaymentDate[]): number {
  let best = { day: 1, drift: Number.POSITIVE_INFINITY, late: Number.POSITIVE_INFINITY };
  for (let day = 1; day <= 31; day += 1) {
    const fit = fitDays(dates, [day]);
    if (better(fit, best)) best = { day, ...fit };
  }
  return best.day;
}

/** The two days of the month twice-monthly payments are for: roughly half a month apart. */
function bestDayPair(dates: PaymentDate[]): { days: [number, number]; drift: number } | null {
  let best: { days: [number, number]; drift: number; late: number } | null = null;
  for (let first = 1; first <= 31; first += 1) {
    for (let second = first + 10; second <= Math.min(31, first + 21); second += 1) {
      const fit = fitDays(dates, [first, second]);
      if (!best || better(fit, best)) best = { days: [first, second], ...fit };
    }
  }
  return best && { days: best.days, drift: best.drift };
}

/** How far the dates sit from the best-placed every-14-days grid, in total days. */
function biweeklyDrift(dates: PaymentDate[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (const anchor of dates) {
    let drift = 0;
    for (const date of dates) {
      const phase = (((date.index - anchor.index) % 14) + 14) % 14;
      drift += Math.min(phase, 14 - phase);
    }
    best = Math.min(best, drift);
  }
  return best;
}

/** Exactly one date in each of three or more back-to-back calendar months. */
function onePerConsecutiveMonth(dates: ISODate[]): boolean {
  if (dates.length < MIN_OCCURRENCES) return false;
  const months = dates.map((date) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)));
  return months.every((month, i) => i === 0 || month === months[i - 1]! + 1);
}

interface Cadence {
  frequency: Frequency;
  label: string;
}

/**
 * Maps an observed rhythm onto a supported frequency. Twice-monthly and
 * every-two-weeks both land near a 14-day gap, so they are told apart by
 * which explains the dates better: every-two-weeks keeps its weekday and
 * drifts through the month; twice-a-month keeps its two days of the month
 * (give or take a weekend) and its weekday wanders.
 */
function cadenceFor(dates: ISODate[], gapDays: number): Cadence | null {
  if (gapDays >= 6 && gapDays <= 8) return { frequency: { kind: 'weekly', intervalWeeks: 1 }, label: 'every week' };

  const calendar = dates.map(paymentDate);
  if (gapDays >= 12 && gapDays <= 18) {
    const biweekly = biweeklyDrift(calendar);
    const twice = dates.length >= 4 ? bestDayPair(calendar) : null;
    const twiceMonthly = (days: [number, number]): Cadence => ({
      frequency: { kind: 'semimonthly', days },
      label: `twice a month (${ordinal(days[0])} and ${ordinal(days[1])})`,
    });
    if (twice && twice.drift < biweekly && twice.drift <= TWICE_MONTHLY_MAX_AVERAGE_DRIFT * dates.length) return twiceMonthly(twice.days);
    if (biweekly <= BIWEEKLY_MAX_AVERAGE_DRIFT * dates.length) return { frequency: { kind: 'weekly', intervalWeeks: 2 }, label: 'every 2 weeks' };
    return null;
  }

  // Monthly by the calendar, not just by the gap: a bill paid on the 3rd, then the 12th, then
  // the 14th is still one payment a month, even though its gaps (40, 33) stray outside a
  // month's length. Missing it would smear a large bill evenly across the days and hide the
  // real low point on the day it actually leaves.
  if ((gapDays >= 26 && gapDays <= 35) || onePerConsecutiveMonth(dates)) {
    const day = bestMonthDay(calendar);
    return { frequency: { kind: 'monthlyDay', day }, label: `monthly on the ${ordinal(day)}` };
  }

  const long = LONG_CADENCES.find((cadence) => gapDays >= cadence.min && gapDays <= cadence.max);
  if (long) {
    const day = bestMonthDay(calendar);
    return { frequency: { kind: 'everyNMonths', months: long.months, day }, label: `${long.label} on the ${ordinal(day)}` };
  }
  return null;
}

/**
 * The scheduled date a payment on `paidOn` was for: the nearest date the
 * frequency produces around it (Aug 9 → the "10th" slot, Aug 10). Weekly
 * rhythms are phased on the payment itself, so it is its own slot.
 */
function slotFor(frequency: Frequency, paidOn: ISODate): ISODate {
  const days =
    frequency.kind === 'monthlyDay' || frequency.kind === 'everyNMonths'
      ? [frequency.day]
      : frequency.kind === 'semimonthly'
        ? [...frequency.days]
        : null;
  if (!days) return paidOn;
  // The scheduled day itself (a Sunday 1st), not the Friday it was paid on.
  const date = paymentDate(paidOn);
  let best: { slot: number; distance: number } | null = null;
  for (const month of date.months) {
    for (const day of days) {
      const slot = month.start + Math.min(day, month.length) - 1;
      const distance = Math.min(...landingDays(slot).map((landing) => Math.abs(landing - date.index)));
      if (!best || distance < best.distance || (distance === best.distance && slot > best.slot)) best = { slot, distance };
    }
  }
  return isoFromDayIndex(best!.slot);
}

/** Recurring series found in named rows (see nameTransactions); `detectRecurring` names them first. */
export function detectRecurringNamed(named: NamedTransaction[]): DetectedRecurring[] {
  const groups = new Map<string, NamedTransaction[]>();
  for (const transaction of named) {
    if (transaction.amountCents === 0) continue;
    const key = seriesKeyOf(transaction);
    groups.set(key, [...(groups.get(key) ?? []), transaction]);
  }

  const detected: DetectedRecurring[] = [];
  let syntheticId = -1;

  // Keys in a fixed order, so synthetic ids (and everything keyed on them) are stable run to run.
  for (const key of [...groups.keys()].sort()) {
    const rows = groups.get(key)!;
    if (rows.length < MIN_OCCURRENCES_LONG) continue;
    const typical = median(rows.map((row) => Math.abs(row.amountCents)));
    if (typical === 0) continue;

    const similar = rows
      .filter((row) => Math.abs(Math.abs(row.amountCents) - typical) <= typical * AMOUNT_TOLERANCE)
      .sort((a, b) => a.date.localeCompare(b.date));
    if (similar.length < MIN_OCCURRENCES_LONG) continue;

    // Same-day repeats (two coffees on one day) are one event for rhythm purposes.
    const dates = [...new Set(similar.map((row) => row.date))];
    if (dates.length < MIN_OCCURRENCES_LONG) continue;
    const gaps = dates.slice(1).map((date, i) => daysBetween(dates[i]!, date));
    const gapDays = median(gaps);

    const cadence = cadenceFor(dates, gapDays);
    if (!cadence) continue;
    const isLong = gapDays >= LONG_CADENCE_DAYS;
    if (!isLong && dates.length < MIN_OCCURRENCES) continue;
    if (isLong && dates.length < MIN_OCCURRENCES && !LONG_CADENCE_CATEGORIES.has(similar.at(-1)!.effectiveCategory ?? '')) continue;

    const onRhythm = gaps.filter((gap) => Math.abs(gap - gapDays) <= Math.max(2, gapDays * 0.2)).length / gaps.length;
    const onAmount = similar.length / rows.length;
    // More sightings mean more trust — up to six for short rhythms, three for long ones.
    const enough = isLong ? 3 : 6;
    const raw = Math.min(1, onRhythm * onAmount * Math.min(1, dates.length / enough) * 1.5);
    const confidence = dates.length < MIN_OCCURRENCES ? Math.min(raw, TWO_SIGHTING_CONFIDENCE_CAP) : raw;
    if (confidence < MIN_CONFIDENCE) continue;

    const last = similar.at(-1)!;
    const signedAmount = last.amountCents > 0 ? typical : -typical;
    detected.push({
      key,
      description: last.displayMerchant,
      accountId: last.accountId,
      amountCents: signedAmount,
      category: last.effectiveCategory,
      cadenceLabel: cadence.label,
      occurrences: dates.length,
      firstDate: dates[0]!,
      lastDate: last.date,
      // Any amount: a price rise after the rhythm is still this payee being paid.
      lastSeen: rows.reduce((latest, row) => (row.date > latest ? row.date : latest), last.date),
      confidence,
      internal: isInternalCategory(last.effectiveCategory),
      rule: {
        // Negative so a proposal can be projected alongside saved rules without colliding.
        id: syntheticId--,
        accountId: last.accountId,
        description: last.displayMerchant,
        amountCents: signedAmount,
        category: last.effectiveCategory,
        frequency: cadence.frequency,
        // Anchored on the slot the last payment covered, so the next occurrence is the NEXT
        // bill — a Verizon due the 10th but paid on the 9th must not reappear on the 10th.
        startDate: slotFor(cadence.frequency, last.date),
        createdAt: new Date(0).toISOString(),
      },
    });
  }

  // Biggest monthly impact first: what matters most to a forecast.
  const perMonth = (item: DetectedRecurring) => Math.abs(item.amountCents) * (30 / Math.max(1, cadenceDaysOf(item.rule.frequency)));
  return detected.sort((a, b) => perMonth(b) - perMonth(a) || a.key.localeCompare(b.key));
}

export function detectRecurring(transactions: EnrichedTransaction[]): DetectedRecurring[] {
  return detectRecurringNamed(nameTransactions(transactions));
}

/**
 * What comes in and goes out per month on things that do NOT repeat —
 * groceries and shopping on one side, an extra shift or a refund on the
 * other. Recurring items alone tell a badly skewed story: bills are a
 * fraction of real outgoings, and steady paycheques are a fraction of real
 * income, so leaving these out overstates a surplus on one side and
 * understates it on the other.
 *
 * Measured as: everything in the lookback window whose payee series is not
 * already projected some other way (`explained`: a proposal being projected,
 * or a payee a saved rule stands for), averaged to a 30-day month. Moves
 * between the user's own accounts (transfers, card payments) are kept apart:
 * they are not income or spending, but for a single account they are real
 * money in or out, so a per-account balance projection needs them.
 *
 * `plannedCents` is what planned occasions in the window were budgeted at
 * (see services/occasions): that spending is in the history but is also
 * projected on each occasion's own day, so it comes out of the average —
 * never below nothing.
 */
export const IRREGULAR_LOOKBACK_DAYS = 90;

export function estimateIrregular(
  transactions: EnrichedTransaction[],
  explained: ReadonlySet<string> | DetectedRecurring[],
  today: ISODate,
  lookbackDays = IRREGULAR_LOOKBACK_DAYS,
  plannedCents = 0,
): IrregularEstimate {
  const windowStart = addDaysISO(today, -lookbackDays);
  const explainedKeys = Array.isArray(explained) ? new Set(explained.map((item) => item.key)) : explained;

  let income = 0;
  let spend = 0;
  let internalNet = 0;
  const byCategory = new Map<string, number>();
  const months = Math.max(1, Math.round(lookbackDays / 30));
  /** Spend per 30-day slice, oldest first — the spread shows how much a month can vary. */
  const slices = Array.from({ length: months }, () => 0);

  for (const transaction of nameTransactions(transactions)) {
    if (transaction.date < windowStart || transaction.date > today) continue;
    if (explainedKeys.has(seriesKeyOf(transaction))) continue;
    if (isInternalCategory(transaction.effectiveCategory)) {
      internalNet += transaction.amountCents;
    } else if (transaction.amountCents >= 0) {
      income += transaction.amountCents;
    } else {
      const spent = -transaction.amountCents;
      spend += spent;
      const category = transaction.effectiveCategory ?? 'Uncategorized';
      byCategory.set(category, (byCategory.get(category) ?? 0) + spent);
      const slice = Math.min(months - 1, Math.floor(daysBetween(windowStart, transaction.date) / 30));
      slices[slice] = (slices[slice] ?? 0) + spent;
    }
  }
  const perMonth = lookbackDays / 30;
  return {
    incomeCentsPerMonth: Math.round(income / perMonth),
    spendCentsPerMonth: Math.round(Math.max(0, spend - plannedCents) / perMonth),
    internalNetCentsPerMonth: Math.round(internalNet / perMonth),
    spendByCategory: [...byCategory]
      .map(([category, cents]) => ({ category, centsPerMonth: Math.round(cents / perMonth) }))
      .sort((a, b) => b.centsPerMonth - a.centsPerMonth || a.category.localeCompare(b.category)),
    spendRange: { lowCents: Math.min(...slices), highCents: Math.max(...slices) },
  };
}
