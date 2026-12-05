import type { DayData, ISODate } from '../../types';

/**
 * How a day's balance is judged on the calendar, the agenda and a day's
 * detail — one rule for all three.
 *
 * A low-balance warning is something to act on, so it belongs to today and
 * the days ahead. A day that is already over keeps its ordinary colours
 * however low it ran: with a threshold of a few thousand dollars, whole past
 * months otherwise turn red for a balance that was perfectly normal. The one
 * thing still marked on a past day is a balance that really went below zero.
 *
 * `thresholdCents` is null when the balance in view is not cash (a card, a
 * loan, net worth): nothing is judged then.
 */
export function dayWarning(day: Pick<DayData, 'date' | 'startBalanceCents' | 'endBalanceCents'>, today: ISODate, thresholdCents: number | null): {
  /** What the day's total is held against: the threshold from today on, zero for a day that has passed. */
  thresholdCents: number | null;
  /** The day began and ended below the threshold (today or later): its entries are shown as warnings too. */
  danger: boolean;
} {
  if (thresholdCents === null) return { thresholdCents: null, danger: false };
  if (day.date < today) return { thresholdCents: Math.min(thresholdCents, 0), danger: false };
  // Entry danger requires the day to BEGIN AND END below the threshold: the dip day (begins healthy) keeps its
  // tones with only a red total, and the recovery day (ends healthy) is fully normal again.
  return { thresholdCents, danger: day.startBalanceCents < thresholdCents && day.endBalanceCents < thresholdCents };
}
