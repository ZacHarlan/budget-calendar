import type { AppSettings, ISODate, NamedTransaction, RecurringRule } from '../types';
import { addDaysISO } from './dateUtils';
import { seriesKeyOf } from './merchantTotals';
import { LATE_POSTING_DAYS } from './subscriptions';

/**
 * "I cancelled it" (Subscriptions) stops the charge everywhere it is
 * projected — the calendar and every forecast — not only on the
 * Subscriptions page. The cancellation in the settings stays the one record:
 * nothing is written to the saved rule, so "I signed up again" (or Undo)
 * brings the charge back by itself.
 *
 * A subscription's key is `<payee series>#<first charge>`; saved rules and
 * proposals are linked to the same payee series (`seriesKeyOf`), so a
 * cancellation finds what projects its charge by that series.
 */

/** The payee series a subscription's key belongs to. */
export const seriesOfSubscription = (subscriptionKey: string): string => {
  const cut = subscriptionKey.lastIndexOf('#');
  return cut < 0 ? subscriptionKey : subscriptionKey.slice(0, cut);
};

/** The user's cancellations by payee series (the latest day, if one series was cancelled twice). */
export function cancelledSeries(settings: Pick<AppSettings, 'cancelledSubscriptions'>): Map<string, ISODate> {
  return cancelledSeriesOf((settings.cancelledSubscriptions ?? []).map(({ key, on }) => [key, on]));
}

/** The same, from cancellations by subscription key (`cancelledFrom`). */
export function cancelledSeriesOf(bySubscription: Iterable<readonly [string, ISODate]>): Map<string, ISODate> {
  const bySeries = new Map<string, ISODate>();
  for (const [key, on] of bySubscription) {
    const series = seriesOfSubscription(key);
    const known = bySeries.get(series);
    if (!known || on > known) bySeries.set(series, on);
  }
  return bySeries;
}

/**
 * The cancellations that still stand, and the day each one's charges stop:
 * the last charge made before cancelling (banks post a few days late), else
 * the day it was cancelled. A series charged again after that is still
 * running — the cancellation didn't take — so it keeps being projected (and
 * the Subscriptions page and alerts say it was charged after cancelling).
 */
export function stoppedSeries(cancelled: ReadonlyMap<string, ISODate>, transactions: NamedTransaction[]): Map<string, ISODate> {
  if (cancelled.size === 0) return new Map();
  const lastBefore = new Map<string, ISODate>();
  const chargedAfter = new Set<string>();
  for (const transaction of transactions) {
    const series = seriesKeyOf(transaction);
    const on = cancelled.get(series);
    if (on === undefined) continue;
    if (transaction.date > addDaysISO(on, LATE_POSTING_DAYS)) chargedAfter.add(series);
    else if (transaction.date > (lastBefore.get(series) ?? '')) lastBefore.set(series, transaction.date);
  }
  const stopped = new Map<string, ISODate>();
  for (const [series, on] of cancelled) {
    if (!chargedAfter.has(series)) stopped.set(series, lastBefore.get(series) ?? on);
  }
  return stopped;
}

/** Saved rules whose payee was cancelled end on the day its charges stopped (in memory only — the rule itself is untouched). */
export function endStoppedRules(rules: RecurringRule[], seriesOf: (ruleId: number) => string | undefined, stopped: ReadonlyMap<string, ISODate>): RecurringRule[] {
  if (stopped.size === 0) return rules;
  return rules.map((rule) => {
    const series = rule.id === undefined ? undefined : seriesOf(rule.id);
    const end = series === undefined ? undefined : stopped.get(series);
    if (end === undefined || (rule.endDate !== undefined && rule.endDate <= end)) return rule;
    return { ...rule, endDate: end };
  });
}
