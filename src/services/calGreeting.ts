/**
 * Cal around the app (version 2): the calendar's daily greeting and the
 * one-time celebrations. Pure, and every line a template filled in by code
 * from the same services the pages use (the forecast, balances, budgets) —
 * never a model, so showing them costs nothing.
 *
 * The greeting is the single most useful fact for the day, most urgent
 * first: a balance about to run low, something overdue, a bill due today or
 * tomorrow, payday close, the week's bills — or a quiet week.
 */
import type { Account, Budget, EnrichedTransaction, ISODate, RecurringException, RecurringRule } from '../types';
import { computeDailySummaries } from './balance';
import { budgetMonth } from './budgets';
import { addDaysISO, addMonthsISO, daysBetween, formatDayLabel, formatMonthYear, monthStartISO } from './dateUtils';
import { formatCentsAbs } from './money';
import { isPlanned } from './occasions';
import { analyzeHistory, kindOf, projectPlan } from './planForecast';

/** How far ahead a low balance, a payday and the week's bills are looked for. */
const LOW_WITHIN_DAYS = 7;
const PAYDAY_WITHIN_DAYS = 3;
const WEEK_DAYS = 7;
/**
 * A debt counts as paid off when it was owed every day from PAID_OFF_LOOKBACK_DAYS
 * ago until it was cleared — at least PAID_OFF_MIN_OWING_DAYS of that, at least
 * PAID_OFF_MIN_CENTS at some point — and owes nothing now. A card paid in full
 * every month touches $0 between statements, so it never counts.
 */
const PAID_OFF_LOOKBACK_DAYS = 120;
const PAID_OFF_MIN_OWING_DAYS = 60;
const PAID_OFF_MIN_CENTS = 100;

type GreetingKind = 'low' | 'overdue' | 'bill' | 'payday' | 'bills-week' | 'quiet';

export interface CalHousehold {
  accounts: Account[];
  transactions: EnrichedTransaction[];
  rules: RecurringRule[];
  exceptions: RecurringException[];
  today: ISODate;
  thresholdCents: number;
  /** Proposals the user turned off: never expected. */
  ignoredKeys?: ReadonlySet<string>;
  /** Payees the user cancelled (services/cancellations.ts): never expected again. */
  cancelled?: ReadonlyMap<string, ISODate>;
}

const signed = (cents: number) => `${cents < 0 ? '−' : ''}${formatCentsAbs(cents)}`;

export function calGreeting(household: CalHousehold): { kind: GreetingKind; text: string } {
  const { accounts, today, thresholdCents, ignoredKeys, cancelled } = household;
  const analysis = analyzeHistory({ accounts, transactions: household.transactions, rules: household.rules, exceptions: household.exceptions, today });

  // A balance about to run low: each account that holds money on its own (savings never hides checking).
  const lows = accounts
    .filter((account) => account.id !== undefined && kindOf(account) === 'deposit')
    .flatMap((account) => {
      const days = projectPlan(analysis, { months: 1, accountIds: new Set([account.id!]), ignoredKeys, cancelled, withOverdue: false }).forecast.days.filter(
        (day) => day.date > today && day.date <= addDaysISO(today, LOW_WITHIN_DAYS),
      );
      const low = days.reduce<{ date: ISODate; balanceCents: number } | null>((lowest, day) => (!lowest || day.balanceCents < lowest.balanceCents ? day : lowest), null);
      return low && low.balanceCents < thresholdCents ? [{ account, ...low }] : [];
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.balanceCents - b.balanceCents);
  const low = lows[0];
  if (low) {
    return {
      kind: 'low',
      text:
        low.balanceCents < 0
          ? `Heads up: ${low.account.name} could go overdrawn on ${formatDayLabel(low.date)}.`
          : `Heads up: ${low.account.name} dips to ${signed(low.balanceCents)} on ${formatDayLabel(low.date)}.`,
    };
  }

  const plan = projectPlan(analysis, { months: 1, ignoredKeys, cancelled });
  const overdue = plan.overdue[0];
  if (overdue) return { kind: 'overdue', text: overdue.kind === 'bill' ? `${overdue.description} hasn't gone out yet.` : `${overdue.description} hasn't arrived yet.` };

  const occasionIds = new Set(household.rules.filter(isPlanned).map((rule) => rule.id));
  const ahead = plan.forecast.occurrences.filter((occurrence) => occurrence.date > today && occurrence.date <= addDaysISO(today, WEEK_DAYS));
  const bills = ahead.filter((occurrence) => occurrence.amountCents < 0 && !occasionIds.has(occurrence.ruleId)).sort((a, b) => a.date.localeCompare(b.date));
  const tomorrow = bills.find((bill) => bill.date === addDaysISO(today, 1));
  if (tomorrow) return { kind: 'bill', text: `${tomorrow.description} due tomorrow — ${formatCentsAbs(tomorrow.amountCents)}.` };

  const pay = ahead.filter((occurrence) => occurrence.amountCents > 0).sort((a, b) => a.date.localeCompare(b.date))[0];
  if (pay && daysBetween(today, pay.date) <= PAYDAY_WITHIN_DAYS) {
    const days = daysBetween(today, pay.date);
    return { kind: 'payday', text: days === 1 ? 'Payday tomorrow.' : `Payday in ${days} days.` };
  }

  if (bills.length > 0) {
    const total = bills.reduce((sum, bill) => sum + bill.amountCents, 0);
    return { kind: 'bills-week', text: `${bills.length} ${bills.length === 1 ? 'bill' : 'bills'} this week, ${formatCentsAbs(total)} in all.` };
  }
  return { kind: 'quiet', text: 'Quiet week ahead.' };
}

export interface Celebration {
  /** Stable: shown once, then remembered. */
  key: string;
  text: string;
}

/**
 * What's worth celebrating, once each: a debt paid off, a budget kept last
 * month, the bank connected. The caller leaves out the ones already shown.
 */
export function calCelebrations({
  accounts,
  transactions,
  budgets,
  today,
  bankSynced,
}: {
  accounts: Account[];
  transactions: EnrichedTransaction[];
  budgets: Budget[];
  today: ISODate;
  /** A bank sync has brought transactions in. */
  bankSynced: boolean;
}): Celebration[] {
  const found: Celebration[] = [];
  const history = transactions.filter((tx) => tx.date <= today);
  const since = addDaysISO(today, -PAID_OFF_LOOKBACK_DAYS);
  for (const account of accounts) {
    if (account.id === undefined || kindOf(account) !== 'debt') continue;
    const days = [...computeDailySummaries({ accounts: [account], transactions: history, occurrences: [], rangeStart: since, rangeEnd: today }).values()].sort((a, b) =>
      a.date.localeCompare(b.date),
    );
    const now = days.find((day) => day.date === today)?.endBalanceCents;
    let lastOwed = -1;
    days.forEach((day, index) => {
      if (day.endBalanceCents < 0) lastOwed = index;
    });
    if (now === undefined || now < 0 || lastOwed < 0) continue;
    const owing = days.slice(0, lastOwed + 1);
    const owedThroughout = owing.every((day) => day.endBalanceCents < 0) && owing.length >= PAID_OFF_MIN_OWING_DAYS;
    if (owedThroughout && Math.min(...owing.map((day) => day.endBalanceCents)) <= -PAID_OFF_MIN_CENTS) {
      found.push({ key: `debt-paid|${account.id}`, text: `${account.name} is paid off. That's a big one — nicely done.` });
    }
  }
  const lastMonth = addMonthsISO(monthStartISO(today), -1);
  for (const budget of budgets) {
    // Only a month the budget was there for: one made since has nothing to celebrate about it.
    if (budget.createdAt && budget.createdAt > lastMonth) continue;
    const status = budgetMonth(budget, transactions, lastMonth.slice(0, 7), today);
    if (status.spentCents > 0 && status.spentCents <= status.limitCents) {
      found.push({
        key: `budget|${budget.id}|${lastMonth.slice(0, 7)}`,
        text: `You stayed under your ${budget.name} budget in ${formatMonthYear(lastMonth)}: ${formatCentsAbs(status.spentCents)} of ${formatCentsAbs(status.limitCents)}.`,
      });
    }
  }
  if (bankSynced) found.push({ key: 'first-sync', text: 'Your bank is connected — new transactions now come in by themselves.' });
  return found;
}
