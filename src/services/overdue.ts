import type { DetectedRecurring, EnrichedTransaction, ISODate, OverdueItem, RecurringException, RecurringRule } from '../types';
import { addDaysISO, dayIndex, daysBetween } from './dateUtils';
import { nameTransactions } from './merchantTotals';
import { isOccasion } from './occasions';
import { createPaymentMatcher, type PaymentMatcher } from './paymentMatch';
import { cadenceDaysOf, expandOccurrences, nextSlot, previousSlot } from './recurrence';

/**
 * Something that always happens by now, hasn't. A bill that usually lands on
 * the 10th and has not by the 13th is a late fee forming; a paycheck that has
 * not arrived is a shortfall forming. Both are worth knowing before the
 * statement says so.
 *
 * Judged conservatively, because a false alarm teaches the user to ignore
 * the real one. A payment counts when it comes from the expected payee at
 * any amount (prices and pay change) and at any time since halfway from the
 * previous due date — early, or late (a bill paid a week late is paid). A
 * few days' grace before anything is raised, only the most recent expected
 * occurrence is judged, and something silent for longer than a cycle (at
 * most six weeks) has probably stopped, not gone late.
 */

const GRACE_DAYS = 3;
const LOOKBACK_DAYS = 45;
/** Without a known payee, a saved rule's payment is recognised by size alone: this close. */
const SIZE_ONLY_TOLERANCE = 0.15;
/** How far before its due date a payment may still be this one, when the rule has no known payee. */
const SIZE_ONLY_EARLY_DAYS = 6;

interface OverdueInput {
  rules: RecurringRule[];
  exceptions: RecurringException[];
  /** Detected series being projected; those a saved rule stands for are judged as that rule. */
  detected: DetectedRecurring[];
  transactions: EnrichedTransaction[];
  today: ISODate;
  /** The forecast's matcher, when it has one (it already knows every series). */
  matcher?: PaymentMatcher;
}

const kindOf = (cents: number): OverdueItem['kind'] => (cents < 0 ? 'bill' : 'income');

/** How long something may be missing before it is taken to have stopped. */
const lifespanDays = (rule: RecurringRule): number => Math.min(Math.max(14, cadenceDaysOf(rule.frequency)), LOOKBACK_DAYS);

/** Halfway between the previous due date and this one: payments after it belong to this one. */
function paidSince(due: ISODate, previous: ISODate | undefined): ISODate {
  return previous ? addDaysISO(previous, Math.ceil(daysBetween(previous, due) / 2)) : addDaysISO(due, -SIZE_ONLY_EARLY_DAYS);
}

export function findOverdue({ rules: allRules, exceptions, detected, transactions, today, matcher: given }: OverdueInput): OverdueItem[] {
  // An occasion is planned spending, not a bill: it can't be missed.
  const rules = allRules.filter((rule) => !isOccasion(rule));
  const overdue: OverdueItem[] = [];
  const latestExpected = addDaysISO(today, -GRACE_DAYS - 1);
  const named = nameTransactions(transactions);
  const matcher =
    given ??
    createPaymentMatcher({
      rules: [...rules, ...detected.map((item) => item.rule)],
      transactions: named,
      today,
      knownSeries: new Map(detected.map((item) => [item.rule.id!, item.key])),
    });
  const paidBetween = (payments: EnrichedTransaction[], from: ISODate) => payments.some((tx) => tx.date >= from && tx.date <= today);

  // A series a saved rule stands for is judged once, as that rule.
  const savedSeries = new Set(rules.flatMap((rule) => (rule.id === undefined ? [] : [matcher.seriesOf(rule.id)]).filter(Boolean)));

  // Patterns found in the history: the next one after the last sighting is due and missing.
  for (const item of detected) {
    if (savedSeries.has(item.key)) continue;
    // The rule is anchored on the slot the last payment covered; the one after it is what is due.
    const slot = item.rule.startDate;
    const next = nextSlot(item.rule, slot);
    if (!next || next > latestExpected) continue;
    const daysLate = daysBetween(next, today);
    if (daysLate > lifespanDays(item.rule)) continue; // gone quiet, not late
    if (paidBetween(matcher.paymentsOf(item.rule), paidSince(next, slot))) continue;
    overdue.push({
      key: `detected|${item.key}|${next}`,
      description: item.description,
      accountId: item.accountId,
      expectedCents: item.amountCents,
      expectedDate: next,
      daysLate,
      kind: kindOf(item.amountCents),
    });
  }

  // Saved rules: the most recent occurrence in the window has no payment.
  const firstDataDate = new Map<number, ISODate>();
  for (const tx of transactions) {
    const seen = firstDataDate.get(tx.accountId);
    if (!seen || tx.date < seen) firstDataDate.set(tx.accountId, tx.date);
  }
  for (const rule of rules) {
    const dataStart = firstDataDate.get(rule.accountId);
    if (!dataStart) continue; // nothing to compare against
    // Never judge a date from before the bank data begins — absence there proves nothing.
    const windowStart = [addDaysISO(today, -LOOKBACK_DAYS), dataStart, rule.startDate].sort().at(-1)!;
    const latest = expandOccurrences([rule], exceptions, windowStart, latestExpected).at(-1);
    if (!latest) continue;
    const daysLate = daysBetween(latest.date, today);
    if (daysLate > lifespanDays(rule)) continue;

    const byPayee = matcher.paymentsOf(rule);
    if (byPayee.length > 0) {
      if (paidBetween(byPayee, paidSince(latest.date, previousSlot(rule, latest.originalDate)))) continue;
    } else {
      // No payee to go on: a payment on this account close to the size, from a few days early on.
      const from = addDaysISO(latest.date, -SIZE_ONLY_EARLY_DAYS);
      const expected = Math.abs(latest.amountCents);
      const sameSize = named.filter(
        (tx) =>
          tx.accountId === rule.accountId &&
          Math.sign(tx.amountCents) === Math.sign(latest.amountCents) &&
          Math.abs(Math.abs(tx.amountCents) - expected) <= expected * SIZE_ONLY_TOLERANCE,
      );
      if (paidBetween(sameSize, from)) continue;
    }
    overdue.push({
      key: `rule|${rule.id}|${latest.originalDate}`,
      description: latest.description,
      accountId: rule.accountId,
      expectedCents: latest.amountCents,
      expectedDate: latest.date,
      daysLate,
      kind: kindOf(latest.amountCents),
    });
  }

  return overdue.sort((a, b) => b.daysLate - a.daysLate || dayIndex(a.expectedDate) - dayIndex(b.expectedDate) || a.description.localeCompare(b.description));
}
