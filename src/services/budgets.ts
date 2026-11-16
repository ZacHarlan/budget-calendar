import type { Budget, BudgetMonth, BudgetRule, EnrichedTransaction, ISODate, NamedTransaction } from '../types';
import { isInternalCategory } from './categories';
import { addMonthsISO, daysInMonthOf, formatDayLabel, formatMonthYear, fromISODate, isoWeek } from './dateUtils';
import { type EmailSection, renderEmailBody } from './emailLayout';
import { nameTransactions } from './merchantTotals';
import { formatCentsAbs } from './money';

/**
 * Monthly budgets: a limit, and a rule for what counts against it — some
 * categories, some stores, weekdays only, nothing bigger than a lunch. A
 * card shared by two people can't say who paid, so a budget is described by
 * what the purchases look like, not by whose they are.
 *
 * Spending is what went out on matching purchases minus what came back on
 * them (a refund lowers it). Moves between the user's own accounts never
 * count. Pure: the Reports tab and the budget email use the same numbers.
 */

/** The pace is not worth saying before this many counted days have passed. */
const MIN_DAYS_FOR_PACE = 5;
/** The heads-up before the limit. */
export const NEAR_LIMIT = 0.8;

const isWeekday = (date: ISODate) => {
  const day = fromISODate(date).getDay();
  return day >= 1 && day <= 5;
};
const words = (text: string) => ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;

export function matchesBudget(rule: BudgetRule, transaction: NamedTransaction): boolean {
  if (transaction.amountCents === 0 || isInternalCategory(transaction.effectiveCategory)) return false;
  if (rule.categories.length > 0 && !rule.categories.includes(transaction.effectiveCategory ?? '')) return false;
  if (rule.weekdaysOnly && !isWeekday(transaction.date)) return false;
  if (rule.maxPerPurchaseCents !== undefined && Math.abs(transaction.amountCents) > rule.maxPerPurchaseCents) return false;
  if (rule.stores?.length) {
    const names = words(`${transaction.displayMerchant} ${transaction.merchant ?? ''} ${transaction.description}`);
    if (!rule.stores.some((store) => names.includes(words(store)))) return false;
  }
  return true;
}

/** The days a budget counts (weekdays for a weekdays-only one) in [from, to], inclusive. */
function countedDays(rule: BudgetRule, from: ISODate, to: ISODate): number {
  let count = 0;
  for (let date = fromISODate(from); date <= fromISODate(to); date.setDate(date.getDate() + 1)) {
    const day = date.getDay();
    if (!rule.weekdaysOnly || (day >= 1 && day <= 5)) count += 1;
  }
  return count;
}

/** One month of a budget ("YYYY-MM"); the current month runs through today. */
export function budgetMonth(budget: Budget, transactions: EnrichedTransaction[], month: string, today: ISODate): BudgetMonth {
  const first = `${month}-01`;
  const last = `${month}-${String(daysInMonthOf(first)).padStart(2, '0')}`;
  const through = today < last ? today : last;
  const purchases = nameTransactions(transactions)
    .filter((tx) => tx.date >= first && tx.date <= through && matchesBudget(budget.rule, tx))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.id ?? 0) - (b.id ?? 0))
    .map((tx) => ({ ...(tx.id !== undefined && { id: tx.id }), date: tx.date, name: tx.displayMerchant, amountCents: tx.amountCents }));
  const spentCents = -purchases.reduce((sum, purchase) => sum + purchase.amountCents, 0);
  const current = today >= first && today <= last;
  const elapsed = current ? countedDays(budget.rule, first, today) : 0;
  const daysLeft = current ? countedDays(budget.rule, today, last) - (budget.rule.weekdaysOnly && !isWeekday(today) ? 0 : 1) : 0;
  const total = elapsed + daysLeft;
  return {
    month,
    spentCents,
    limitCents: budget.monthlyLimitCents,
    purchases,
    daysLeft,
    ...(current && elapsed >= MIN_DAYS_FOR_PACE && { projectedCents: Math.round((spentCents * total) / elapsed) }),
  };
}

/** This month and the `count − 1` before it, oldest first. */
export function budgetHistory(budget: Budget, transactions: EnrichedTransaction[], today: ISODate, count = 6): BudgetMonth[] {
  const named = nameTransactions(transactions);
  return Array.from({ length: count }, (_, i) => budgetMonth(budget, named, addMonthsISO(today, i - count + 1).slice(0, 7), today));
}

/**
 * Why a budget email is due today, as stable keys (each is sent once): the
 * Monday progress note, and — once a month each — passing 80% and going over.
 */
export function budgetEmailReasons(status: BudgetMonth, today: ISODate): string[] {
  const reasons: string[] = [];
  if (fromISODate(today).getDay() === 1) reasons.push(`week|${isoWeek(today)}`);
  if (status.spentCents > status.limitCents) reasons.push(`over|${status.month}`);
  else if (status.spentCents >= status.limitCents * NEAR_LIMIT) reasons.push(`near|${status.month}`);
  return reasons;
}

/**
 * The budget's own email: this month so far, every purchase, last month —
 * all bullets. It says nothing about the rest of the household's money, so it
 * can go to the person whose budget it is.
 */
export function renderBudgetEmail(budget: Budget, status: BudgetMonth, previous: BudgetMonth | undefined, appUrl: string): { subject: string; text: string; html: string } {
  const monthName = formatMonthYear(`${status.month}-01`).split(' ')[0]!;
  const left = status.limitCents - status.spentCents;
  const percent = status.limitCents > 0 ? Math.round((status.spentCents / status.limitCents) * 100) : 0;
  const days = (n: number) => `${n} ${budget.rule.weekdaysOnly ? (n === 1 ? 'weekday' : 'weekdays') : n === 1 ? 'day' : 'days'}`;
  const items = [
    {
      main: `Spent ${formatCentsAbs(status.spentCents)} of ${formatCentsAbs(status.limitCents)} (${percent}%)`,
      sub: left >= 0 ? `${formatCentsAbs(left)} left${status.daysLeft > 0 ? ` for the ${days(status.daysLeft)} remaining` : ''}.` : `Over by ${formatCentsAbs(-left)}.`,
    },
    ...(status.projectedCents !== undefined && left >= 0
      ? [{ main: `At this pace: about ${formatCentsAbs(status.projectedCents)} by the end of ${monthName}` }]
      : []),
    {
      main: status.purchases.length === 0 ? 'No purchases yet this month' : `${status.purchases.length} ${status.purchases.length === 1 ? 'purchase' : 'purchases'} this month`,
      children: status.purchases.map((purchase) => `${formatDayLabel(purchase.date)}: ${purchase.name} ${purchase.amountCents > 0 ? 'refund ' : ''}${formatCentsAbs(purchase.amountCents)}`),
    },
    ...(previous ? [{ main: `Last month: ${formatCentsAbs(previous.spentCents)} of ${formatCentsAbs(previous.limitCents)}` }] : []),
  ];
  const sections: EmailSection[] = [{ title: `${budget.name} — ${monthName}`, items }];
  const subject =
    left < 0
      ? `${budget.name}: over budget by ${formatCentsAbs(-left)} in ${monthName}`
      : `${budget.name}: ${formatCentsAbs(status.spentCents)} of ${formatCentsAbs(status.limitCents)} spent in ${monthName}`;
  return {
    subject: subject.replace(/\s+/g, ' '),
    ...renderEmailBody(sections, { appUrl, note: `You get this because the "${budget.name}" budget email is on. Change who gets it, or turn it off, in Reports → Budgets.` }),
  };
}
