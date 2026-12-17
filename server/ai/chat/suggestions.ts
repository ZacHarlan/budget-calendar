import { addDaysISO, addMonthsISO, monthEndISO, monthStartISO } from '../../../src/services/dateUtils';
import { debtsFrom } from '../../../src/services/payoff';
import { cancelledSeries } from '../../../src/services/cancellations';
import { analyzeHistory, projectPlan } from '../../../src/services/planForecast';
import { computeAggregates } from '../aggregates';
import { UNCATEGORIZED } from '../categories';
import { merchantLabel } from './privacy';
import type { ChatData } from './tools';

/**
 * The three questions an empty chat offers, from the user's own data —
 * worked out here with the same services as the pages, never by the model
 * (reading the chat never costs anything). Each slot has a question that
 * fits any household for when the data says nothing yet.
 */
export function suggestQuestions(data: ChatData): string[] {
  const { today } = data;

  // What was spent on most last month (the Reports figures).
  const lastMonthStart = addMonthsISO(monthStartISO(today), -1);
  const lastMonthEnd = monthEndISO(lastMonthStart);
  const rows = data.transactions
    .filter((tx) => tx.date >= lastMonthStart && tx.date <= lastMonthEnd)
    .map((tx) => ({ date: tx.date, amountCents: tx.amountCents, merchant: merchantLabel(tx), category: tx.effectiveCategory ?? UNCATEGORIZED }));
  const top = computeAggregates(rows, lastMonthStart, lastMonthEnd)
    .byCategory.filter((entry) => entry.category !== UNCATEGORIZED && entry.spentCents > 0)
    .sort((a, b) => b.spentCents - a.spentCents)[0];
  const spending = `How much did I spend on ${(top?.category ?? 'groceries').toLowerCase()} last month?`;

  // Bills in the next two weeks, else safe to spend.
  const soon = addDaysISO(today, 14);
  const plan = projectPlan(analyzeHistory({ accounts: data.accounts, transactions: data.transactions, rules: data.rules, exceptions: data.exceptions, today }), {
    months: 1,
    ignoredKeys: new Set(data.settings.ignoredRecurring ?? []),
    cancelled: cancelledSeries(data.settings),
  });
  const billsSoon = plan.forecast.occurrences.some((occurrence) => occurrence.amountCents < 0 && occurrence.date <= soon);
  const ahead = billsSoon ? 'What bills are due in the next two weeks?' : 'What is safe to spend until my next paycheck?';

  // Debts, when there are any.
  const owed = debtsFrom(data.accounts, data.transactions, today).filter((debt) => debt.owedCents > 0);
  const debts = owed.length > 0 ? 'When will my debts be paid off, and what would $100 extra a month change?' : 'What did I spend the most on this month?';

  return [spending, ahead, debts];
}
