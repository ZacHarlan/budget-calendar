import type { SafeToSpend } from '../types';
import { isInternalCategory } from './categories';
import { addDaysISO } from './dateUtils';
import { goalsReservedCents } from './goals';
import { analyzeHistory, type ForecastPlanInput, type HistoryAnalysis, kindOf, projectPlan } from './planForecast';
import { cadenceDaysOf } from './recurrence';

/**
 * The one number that changes behaviour in the moment: how much can be
 * spent today without the balance dropping below the threshold before the
 * next paycheck lands.
 *
 * Counts only what is scheduled — saved rules and detected pay and bills —
 * and deliberately leaves out the everyday-spending average, because that
 * is exactly the money being decided about; counting it would spend it
 * twice. Only deposit accounts count: a card cannot be "spent from" in this
 * sense.
 *
 * "The next paycheck" is real pay: income that comes at least monthly and
 * is a meaningful share of the biggest such payment. A few cents of savings
 * interest or a small weekly transfer is money in, and still counted on its
 * day — it just does not end the window early and hide the rent due before
 * the real payday.
 *
 * Money being put aside for a savings goal is not spare either: each goal's
 * shares through this month are held back (services/goals.ts) — unless the
 * goal falls inside the window, where its spending is already in the
 * balances.
 */

/** With no paycheck in sight, how far ahead to look. */
const FALLBACK_WINDOW_DAYS = 30;
/** Pay comes at least this often; a yearly bonus is not the paycheck. */
const PAYCHECK_MAX_CADENCE_DAYS = 31;
/** A paycheck is at least this share of the biggest one in view (two earners both count)… */
const PAYCHECK_SHARE = 0.2;
/** …and at least this much. */
const PAYCHECK_FLOOR_CENTS = 10_000;

type SafeToSpendInput = Omit<ForecastPlanInput, 'months' | 'committedOnly'> & {
  thresholdCents: number;
  /** A ready analysis of the same inputs, to skip redoing it. */
  analysis?: HistoryAnalysis;
};

export function safeToSpend(input: SafeToSpendInput): SafeToSpend {
  const { today, thresholdCents } = input;
  // Only accounts that hold money: a card balance is not money to spend.
  const inView = input.accounts.filter((account) => account.id !== undefined && (!input.accountIds || input.accountIds.has(account.id)));
  const deposits = new Set(inView.filter((account) => kindOf(account) === 'deposit').map((account) => account.id!));

  if (deposits.size === 0) {
    return { applicable: false, amountCents: 0, untilDate: today, lowDate: today, lowBalanceCents: 0, thresholdCents };
  }

  const analysis = input.analysis ?? analyzeHistory(input);
  const { forecast } = projectPlan(analysis, { accountIds: deposits, months: 3, committedOnly: true, ignoredKeys: input.ignoredKeys, cancelled: input.cancelled, withOverdue: false });

  const ruleById = new Map([...analysis.rules, ...analysis.proposals.map((item) => item.rule)].map((rule) => [rule.id, rule]));
  const pay = forecast.occurrences.filter((o) => {
    const rule = ruleById.get(o.ruleId);
    return o.date > today && o.amountCents > 0 && !isInternalCategory(o.category) && rule !== undefined && cadenceDaysOf(rule.frequency) <= PAYCHECK_MAX_CADENCE_DAYS;
  });
  const biggest = Math.max(0, ...pay.map((o) => o.amountCents));
  const next = pay.find((o) => o.amountCents >= Math.max(PAYCHECK_FLOOR_CENTS, biggest * PAYCHECK_SHARE));

  const windowEnd = next ? addDaysISO(next.date, -1) : addDaysISO(today, FALLBACK_WINDOW_DAYS);
  // The balance on payday already includes the pay, so the window stops the day before.
  const window = forecast.days.filter((day) => day.date >= today && day.date <= (windowEnd < today ? today : windowEnd));
  const tightest = window.reduce((low, day) => (day.balanceCents < low.balanceCents ? day : low), window[0] ?? { date: today, balanceCents: 0 });
  const reservedCents = goalsReservedCents(analysis.rules, today, deposits, window[window.length - 1]?.date ?? today);

  return {
    applicable: true,
    amountCents: Math.max(0, tightest.balanceCents - thresholdCents - reservedCents),
    ...(reservedCents > 0 && { reservedCents }),
    untilDate: next?.date ?? windowEnd,
    lowDate: tightest.date,
    lowBalanceCents: tightest.balanceCents,
    thresholdCents,
    ...(next && { nextIncome: { date: next.date, description: next.description, amountCents: next.amountCents } }),
  };
}
