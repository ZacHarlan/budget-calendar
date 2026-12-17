import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import type {
  Account,
  AppSettings,
  EnrichedTransaction,
  Frequency,
  ISODate,
  PayoffResult,
  Receipt,
  PayoffStrategy,
  RecurringException,
  RecurringRule,
} from '../../../src/types';
import { computeDailySummaries } from '../../../src/services/balance';
import { budgetMonth } from '../../../src/services/budgets';
import { addDaysISO, daysBetween, isValidISODate, monthStartISO } from '../../../src/services/dateUtils';
import { formatCents, parseDollarsToCents } from '../../../src/services/money';
import { creditFloats, debtsFrom, defaultBudgetCents, planPayoff, unconnectedLenders } from '../../../src/services/payoff';
import { cancelledSeries } from '../../../src/services/cancellations';
import { analyzeHistory, type HistoryAnalysis, kindOf, projectPlan } from '../../../src/services/planForecast';
import { planGoals } from '../../../src/services/goals';
import { isPlanned, planOccasions } from '../../../src/services/occasions';
import { scheduleBetween } from '../../../src/services/recurrence';
import { safeToSpend } from '../../../src/services/safeToSpend';
import { computeAggregates } from '../aggregates';
import { UNCATEGORIZED } from '../categories';
import { calculate } from './calculator';
import type { Concern } from './mood';
import { accountLabels, maskNumbers, merchantLabel } from './privacy';

/**
 * The chat model's lookups. Every figure is computed here, by the same
 * services the calendar, Forecast, Debt and Reports pages use — the model
 * reads results and explains them; it never does the math. Read-only: no
 * tool changes anything.
 */

/** Everything a turn's lookups read, loaded once per turn. */
export interface ChatData {
  today: ISODate;
  accounts: Account[];
  /** All history, plus any future-dated rows on the books. */
  transactions: EnrichedTransaction[];
  rules: RecurringRule[];
  exceptions: RecurringException[];
  settings: AppSettings;
  /** Receipts that were read (Receipts tab): what was bought, item by item. */
  receipts: Pick<Receipt, 'date' | 'merchant' | 'items' | 'status'>[];
}

export interface ToolOutcome {
  /** What goes back to the model (JSON). */
  result: unknown;
  isError: boolean;
}

const money = (cents: number): string => formatCents(cents);
const MAX_ROWS = 100;

const date = z.string().refine(isValidISODate, 'use YYYY-MM-DD');
const dollars = z.number().finite().nonnegative();

/** A plain-language line for what a lookup did — shown under the reply ("Searched transactions for “costco”"). */
export function lookupLabel(name: string, input: unknown): string {
  const args = (input ?? {}) as Record<string, unknown>;
  const range = args.start || args.end ? ` (${args.start ?? '…'} to ${args.end ?? '…'})` : '';
  const account = typeof args.account === 'string' && args.account ? ` in ${args.account}` : '';
  switch (name) {
    case 'find_transactions':
      return `Searched transactions${args.text ? ` for “${String(args.text)}”` : ''}${args.category ? ` in ${String(args.category)}` : ''}${account}${range}`;
    case 'spending_summary':
      return `Summarized spending${account}${range}`;
    case 'balance_history':
      return `Checked balances${account}${range}`;
    case 'forecast':
      return `Looked ${Number(args.months) || 3} months ahead${account}`;
    case 'debts':
      return 'Checked debts and the payoff plan';
    case 'recurring':
      return 'Checked repeating bills and pay';
    case 'receipt_items':
      return `Checked receipts${args.text ? ` for “${String(args.text)}”` : ''}${args.category ? ` in ${String(args.category)}` : ''}${range}`;
    case 'calculate':
      return `Calculated ${String(args.expression ?? '')}`.slice(0, 120);
    default:
      return `Used ${name}`;
  }
}

const FREQUENCY_WORDS = ['first', 'second', 'third', 'fourth'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function describeFrequency(frequency: Frequency): string {
  switch (frequency.kind) {
    case 'weekly':
      return frequency.intervalWeeks === 1 ? 'weekly' : 'every 2 weeks';
    case 'semimonthly':
      return `twice a month (days ${frequency.days[0]} and ${frequency.days[1]})`;
    case 'monthlyDay':
      return `monthly on day ${frequency.day}`;
    case 'monthlyNthWeekday':
      return `monthly on the ${frequency.nth === 'last' ? 'last' : FREQUENCY_WORDS[frequency.nth - 1]} ${WEEKDAYS[frequency.weekday]}`;
    case 'everyNMonths':
      return frequency.months === 12 ? `yearly on day ${frequency.day}` : `every ${frequency.months} months on day ${frequency.day}`;
  }
}

const TOOLS: Anthropic.Tool[] = [
  {
    name: 'find_transactions',
    description:
      'Search real transactions across all history. Returns exact totals over ALL matches (money out, money in, net, by month, by category) plus up to `limit` example rows. Use for specific purchases, payees, amounts or "when did I last…". Amounts are in dollars; negative = money out.',
    input_schema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Words that must all appear in the bank text or merchant name, e.g. "costco" or "netflix".' },
        category: { type: 'string', description: 'Exact category name (see the snapshot), e.g. "Groceries".' },
        account: { type: 'string', description: 'Account name or part of it, as in the snapshot. Omit for all accounts.' },
        start: { type: 'string', description: 'First date, YYYY-MM-DD.' },
        end: { type: 'string', description: 'Last date, YYYY-MM-DD.' },
        min_amount: { type: 'number', description: 'Smallest size in dollars (ignores sign).' },
        max_amount: { type: 'number', description: 'Largest size in dollars (ignores sign).' },
        direction: { type: 'string', enum: ['spending', 'income', 'any'], description: 'Money out, money in, or both (default).' },
        sort: { type: 'string', enum: ['newest', 'oldest', 'largest'], description: 'Order of the example rows (default newest).' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_ROWS, description: `How many example rows (default 25, at most ${MAX_ROWS}). Totals always cover every match.` },
      },
    },
  },
  {
    name: 'spending_summary',
    description:
      'Exact totals for a period, as the Reports page computes them: income, spending, net, transfers between own accounts (not spending), fees, spending and income by category, by month, top merchants, repeating charges and the largest transactions.',
    input_schema: {
      type: 'object',
      properties: {
        start: { type: 'string', description: 'First date, YYYY-MM-DD.' },
        end: { type: 'string', description: 'Last date, YYYY-MM-DD.' },
        account: { type: 'string', description: 'Account name or part of it. Omit for all accounts.' },
      },
      required: ['start', 'end'],
    },
  },
  {
    name: 'balance_history',
    description:
      'End-of-day balances between two past dates (up to today), computed like the calendar. By default the accounts that hold money (checking, savings) combined; name one account, or "all" for everything including cards and loans (then debts count against the total).',
    input_schema: {
      type: 'object',
      properties: {
        start: { type: 'string', description: 'First date, YYYY-MM-DD.' },
        end: { type: 'string', description: 'Last date, YYYY-MM-DD (not after today).' },
        account: { type: 'string', description: 'Account name, or "all". Default: accounts that hold money.' },
      },
      required: ['start', 'end'],
    },
  },
  {
    name: 'forecast',
    description:
      'The Forecast page\'s look ahead: month-by-month expected income, bills, everyday spending (an average), transfers and ending balance, plus what already happened in the current month; the lowest point; scheduled items in the next 30 days; bills or pay that are overdue; and safe to spend until the next paycheck. By default the accounts that hold money; name an account, or "all".',
    input_schema: {
      type: 'object',
      properties: {
        months: { type: 'integer', minimum: 1, maximum: 12, description: 'How many months ahead (default 3).' },
        account: { type: 'string', description: 'Account name, or "all". Default: accounts that hold money.' },
      },
    },
  },
  {
    name: 'debts',
    description:
      'Every debt (cards, loans, lines of credit) with what is owed, interest rate, minimum and recent payments, and the Debt page\'s payoff plan: order, debt-free month, total interest — for avalanche (highest rate first) or snowball (smallest balance first), a chosen monthly budget, and optionally extra money per month.',
    input_schema: {
      type: 'object',
      properties: {
        strategy: { type: 'string', enum: ['avalanche', 'snowball'], description: 'Default avalanche.' },
        monthly_budget: { type: 'number', description: 'Dollars a month toward all debts. Default: the pace already being paid, never below the minimums.' },
        extra_per_month: { type: 'number', description: 'Extra dollars a month on top of the budget, to compare.' },
      },
    },
  },
  {
    name: 'recurring',
    description:
      'Repeating bills and pay: the rules the user saved, and the ones detected in their history (not saved yet, or turned off), with amounts, how often, account, and the next expected date. Also planned occasions (birthdays, anniversaries): each one\'s budget and next date, and when to set its money aside. And savings goals: each one\'s target and date, this month\'s share, and what the plan has aside so far.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'receipt_items',
    description:
      'What saved receipts say was bought, item by item: totals over ALL matching items, by item category and by store, plus example rows. Only purchases with a receipt are here — not every purchase has one; bank totals come from find_transactions and spending_summary.',
    input_schema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Words that must all appear in the item or the store, e.g. "milk" or "costco diapers".' },
        category: { type: 'string', description: 'The item category, e.g. "Groceries".' },
        start: { type: 'string', description: 'First date, YYYY-MM-DD.' },
        end: { type: 'string', description: 'Last date, YYYY-MM-DD.' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_ROWS, description: `How many example rows (default 25, at most ${MAX_ROWS}).` },
      },
    },
  },
  {
    name: 'calculate',
    description: 'Exact arithmetic: + - * / ^, parentheses, percentages ("12%" = 0.12), and "$1,234.56"-style numbers. Use instead of doing sums yourself.',
    input_schema: { type: 'object', properties: { expression: { type: 'string', description: 'e.g. "(1234.56 - 200) * 12"' } }, required: ['expression'] },
  },
];

const SCHEMAS = {
  find_transactions: z.object({
    text: z.string().trim().max(100).optional(),
    category: z.string().trim().max(80).optional(),
    account: z.string().trim().max(160).optional(),
    start: date.optional(),
    end: date.optional(),
    min_amount: dollars.optional(),
    max_amount: dollars.optional(),
    direction: z.enum(['spending', 'income', 'any']).optional(),
    sort: z.enum(['newest', 'oldest', 'largest']).optional(),
    limit: z.number().int().min(1).max(MAX_ROWS).optional(),
  }),
  spending_summary: z.object({ start: date, end: date, account: z.string().trim().max(160).optional() }),
  balance_history: z.object({ start: date, end: date, account: z.string().trim().max(160).optional() }),
  forecast: z.object({ months: z.number().int().min(1).max(12).optional(), account: z.string().trim().max(160).optional() }),
  debts: z.object({
    strategy: z.enum(['avalanche', 'snowball']).optional(),
    monthly_budget: dollars.optional(),
    extra_per_month: dollars.optional(),
  }),
  recurring: z.object({}).passthrough(),
  receipt_items: z.object({
    text: z.string().trim().max(100).optional(),
    category: z.string().trim().max(80).optional(),
    start: date.optional(),
    end: date.optional(),
    limit: z.number().int().min(1).max(MAX_ROWS).optional(),
  }),
  calculate: z.object({ expression: z.string().min(1).max(500) }),
};

/** A mistake the model can fix: sent back as an error result, in words it can act on. */
class ToolInputError extends Error {}

const toCents = (value: number): number => {
  const cents = parseDollarsToCents(value.toFixed(2));
  if (cents === null) throw new ToolInputError(`Not an amount: ${value}`);
  return cents;
};

/** Every `…Cents` field becomes a dollar string under the name without the suffix. */
function presentMoney(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(presentMoney);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) =>
        key.endsWith('Cents') && typeof inner === 'number' ? [key.slice(0, -5), money(inner)] : [key, presentMoney(inner)],
      ),
    );
  }
  return value;
}

export function createToolbox(data: ChatData) {
  const { today } = data;
  const labels = accountLabels(data.accounts);
  const holdsMoney = labels.entries.filter(({ account }) => kindOf(account) === 'deposit');
  const history = data.transactions.filter((tx) => tx.date <= today);
  let analysis: HistoryAnalysis | null = null;
  const analyzed = () => (analysis ??= analyzeHistory({ accounts: data.accounts, transactions: data.transactions, rules: data.rules, exceptions: data.exceptions, today }));
  const ignoredKeys = new Set(data.settings.ignoredRecurring ?? []);
  const cancelled = cancelledSeries(data.settings);
  const categories = new Set(data.transactions.map((tx) => tx.effectiveCategory ?? UNCATEGORIZED));
  /** Bad news this reply's lookups found (Cal's mood: good news is never smiled over then). */
  const found = new Set<Concern>();

  const accountList = () => labels.entries.map((entry) => entry.label).join('; ');

  /** An account the model named → its id; "all" → every account; nothing → `fallback`. */
  function resolveAccounts(query: string | undefined, fallback: 'every' | 'holds-money'): { ids: Set<number>; label: string } {
    const every = { ids: new Set(labels.entries.map((entry) => entry.account.id!)), label: 'all accounts' };
    if (!query) {
      if (fallback === 'every' || holdsMoney.length === 0) return every;
      return { ids: new Set(holdsMoney.map((entry) => entry.account.id!)), label: `accounts that hold money (${holdsMoney.map((entry) => entry.label).join('; ')})` };
    }
    const wanted = query.toLowerCase();
    if (wanted === 'all' || wanted === 'all accounts') return every;
    const exact = labels.entries.filter((entry) => entry.label.toLowerCase() === wanted);
    const partial = exact.length > 0 ? exact : labels.entries.filter((entry) => entry.label.toLowerCase().includes(wanted));
    if (partial.length === 1) return { ids: new Set([partial[0]!.account.id!]), label: partial[0]!.label };
    if (partial.length === 0) throw new ToolInputError(`No account matches "${query}". Accounts: ${accountList()}.`);
    throw new ToolInputError(`"${query}" matches several accounts: ${partial.map((entry) => entry.label).join('; ')}. Name one.`);
  }

  function checkRange(start: ISODate, end: ISODate): void {
    if (start > end) throw new ToolInputError('start must not be after end.');
    if (daysBetween(start, end) > 366 * 5) throw new ToolInputError('Ask about at most five years at a time.');
  }

  const row = (tx: EnrichedTransaction) => ({
    date: tx.date,
    merchant: merchantLabel(tx),
    category: tx.effectiveCategory ?? UNCATEGORIZED,
    amount: money(tx.amountCents),
    account: labels.labelOf(tx.accountId),
  });

  function findTransactions(input: z.infer<typeof SCHEMAS.find_transactions>) {
    if (input.start && input.end) checkRange(input.start, input.end);
    const accounts = resolveAccounts(input.account, 'every');
    if (input.category && !categories.has(input.category)) {
      const match = [...categories].find((name) => name.toLowerCase() === input.category!.toLowerCase());
      if (!match) throw new ToolInputError(`No transactions are in a category called "${input.category}". Categories in use: ${[...categories].sort().join(', ')}.`);
      input.category = match;
    }
    const words = (input.text ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const min = input.min_amount === undefined ? null : toCents(input.min_amount);
    const max = input.max_amount === undefined ? null : toCents(input.max_amount);
    const direction = input.direction ?? 'any';

    const matches = data.transactions.filter((tx) => {
      if (!accounts.ids.has(tx.accountId)) return false;
      if (input.start && tx.date < input.start) return false;
      if (input.end && tx.date > input.end) return false;
      if (direction === 'spending' && tx.amountCents >= 0) return false;
      if (direction === 'income' && tx.amountCents <= 0) return false;
      const size = Math.abs(tx.amountCents);
      if (min !== null && size < min) return false;
      if (max !== null && size > max) return false;
      if (input.category && (tx.effectiveCategory ?? UNCATEGORIZED) !== input.category) return false;
      if (words.length > 0) {
        const haystack = `${tx.description} ${tx.merchant ?? ''}`.toLowerCase();
        if (!words.every((word) => haystack.includes(word))) return false;
      }
      return true;
    });

    const out = matches.reduce((sum, tx) => sum + Math.min(tx.amountCents, 0), 0);
    const into = matches.reduce((sum, tx) => sum + Math.max(tx.amountCents, 0), 0);
    const group = (keyOf: (tx: EnrichedTransaction) => string) => {
      const groups = new Map<string, { out: number; in: number; count: number }>();
      for (const tx of matches) {
        const entry = groups.get(keyOf(tx)) ?? { out: 0, in: 0, count: 0 };
        entry.out += Math.min(tx.amountCents, 0);
        entry.in += Math.max(tx.amountCents, 0);
        entry.count += 1;
        groups.set(keyOf(tx), entry);
      }
      return groups;
    };
    const sort = input.sort ?? 'newest';
    const ordered = [...matches].sort((a, b) =>
      sort === 'largest' ? Math.abs(b.amountCents) - Math.abs(a.amountCents) || b.date.localeCompare(a.date) : sort === 'oldest' ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date),
    );
    const shown = ordered.slice(0, input.limit ?? 25);
    const dates = matches.map((tx) => tx.date).sort();
    const months = [...group((tx) => tx.date.slice(0, 7))].sort(([a], [b]) => a.localeCompare(b));
    // Biggest first, by how much money moved either way.
    const byCategory = [...group((tx) => tx.effectiveCategory ?? UNCATEGORIZED)].sort(([, a], [, b]) => b.in - b.out - (a.in - a.out)).slice(0, 10);

    return {
      searched: accounts.label,
      matched: matches.length,
      money_out: money(-out),
      money_in: money(into),
      net: money(out + into),
      ...(matches.length > 0 && { first_date: dates[0], last_date: dates.at(-1) }),
      ...(months.length > 1 && { by_month: months.slice(-24).map(([month, g]) => ({ month, money_out: money(-g.out), money_in: money(g.in), count: g.count })) }),
      ...(!input.category && byCategory.length > 1 && { by_category: byCategory.map(([category, g]) => ({ category, money_out: money(-g.out), money_in: money(g.in), count: g.count })) }),
      transactions: shown.map(row),
      note: shown.length < matches.length ? `Showing ${shown.length} of ${matches.length}; the totals above cover all ${matches.length}.` : `All ${matches.length} shown.`,
    };
  }

  function spendingSummary(input: z.infer<typeof SCHEMAS.spending_summary>) {
    checkRange(input.start, input.end);
    const accounts = resolveAccounts(input.account, 'every');
    const rows = data.transactions
      .filter((tx) => accounts.ids.has(tx.accountId) && tx.date >= input.start && tx.date <= input.end)
      .map((tx) => ({ date: tx.date, amountCents: tx.amountCents, merchant: merchantLabel(tx), category: tx.effectiveCategory ?? UNCATEGORIZED }));
    const aggregates = computeAggregates(rows, input.start, input.end);
    // A period reaching into this month, with a budget already over its limit.
    if (input.start <= today && input.end >= monthStartISO(today)) {
      const month = today.slice(0, 7);
      if ((data.settings.budgets ?? []).some((budget) => budgetMonth(budget, data.transactions, month, today).spentCents > budget.monthlyLimitCents)) found.add('budget-over');
    }
    return {
      accounts: accounts.label,
      ...(presentMoney({ ...aggregates, topMerchants: aggregates.topMerchants.slice(0, 15), largest: aggregates.largest.slice(0, 10) }) as object),
      note: 'Spending excludes transfers between your own accounts and card payments (shown as internalTransfer).',
    };
  }

  function balanceHistory(input: z.infer<typeof SCHEMAS.balance_history>) {
    checkRange(input.start, input.end);
    if (input.end > today) throw new ToolInputError(`end must not be after today (${today}); use forecast for the future.`);
    const accounts = resolveAccounts(input.account, 'holds-money');
    const inView = data.accounts.filter((account) => accounts.ids.has(account.id!));
    const days = [...computeDailySummaries({ accounts: inView, transactions: history, occurrences: [], rangeStart: input.start, rangeEnd: input.end }).values()].sort((a, b) =>
      a.date.localeCompare(b.date),
    );
    if (days.length === 0) return { accounts: accounts.label, points: [] };
    const low = days.reduce((best, day) => (day.endBalanceCents < best.endBalanceCents ? day : best));
    const high = days.reduce((best, day) => (day.endBalanceCents > best.endBalanceCents ? day : best));
    const step = days.length <= 45 ? 1 : 7;
    const points = days.filter((_, i) => i % step === 0 || i === days.length - 1).map((day) => ({ date: day.date, balance: money(day.endBalanceCents) }));
    const mixed = inView.some((account) => kindOf(account) === 'debt');
    return {
      accounts: accounts.label,
      points,
      ...(step > 1 && { note: 'Weekly points; lowest and highest are exact.' }),
      lowest: { date: low.date, balance: money(low.endBalanceCents) },
      highest: { date: high.date, balance: money(high.endBalanceCents) },
      ...(mixed && { includes_debts: 'Cards and loans are in this total, so what they owe counts against it.' }),
    };
  }

  function forecast(input: z.infer<typeof SCHEMAS.forecast>) {
    const months = input.months ?? 3;
    const accounts = resolveAccounts(input.account, 'holds-money');
    const plan = projectPlan(analyzed(), { months, accountIds: accounts.ids, ignoredKeys, cancelled });
    const { forecast: result } = plan;
    const soon = addDaysISO(today, 30);
    if (plan.overdue.length > 0) found.add('overdue');
    if (plan.overdraftRelevant && result.low.balanceCents < 0) found.add('overdraft');
    const spendable = plan.overdraftRelevant
      ? safeToSpend({
          accounts: data.accounts,
          transactions: data.transactions,
          rules: data.rules,
          exceptions: data.exceptions,
          today,
          thresholdCents: data.settings.lowBalanceThresholdCents,
          accountIds: accounts.ids,
          ignoredKeys,
          cancelled,
          analysis: analyzed(),
        })
      : null;
    return {
      accounts: accounts.label,
      starting_balance_today: money(result.startBalanceCents),
      lowest: { date: result.low.date, balance: money(result.low.balanceCents) },
      about_the_months:
        'Each month\'s income, spending, transfers and net are what is still expected — for the current month, from tomorrow. What already happened this month is in so_far_this_month; the whole month is the two added up. net is the balance\'s change: income − spending + transfers_and_card_payments.',
      months: result.months.map((month) => ({
        month: month.month,
        through: month.monthEnd,
        ...(month.actual && {
          so_far_this_month: {
            through: month.actual.through,
            income: money(month.actual.incomeCents),
            spending: money(month.actual.expenseCents),
            transfers_and_card_payments: money(month.actual.transfersNetCents),
            net: money(month.actual.netCents),
          },
        }),
        income: money(month.incomeCents),
        of_which_repeating_pay: money(month.recurringIncomeCents),
        of_which_irregular_income_average: money(month.irregularIncomeCents),
        spending: money(month.expenseCents),
        of_which_repeating_bills: money(month.recurringExpenseCents),
        of_which_everyday_spending_average: money(month.variableSpendCents),
        transfers_and_card_payments: money(month.transfersNetCents),
        net: money(month.netCents),
        end_balance: money(month.endBalanceCents),
        low: { date: month.lowDate, balance: money(month.lowBalanceCents) },
      })),
      scheduled_next_30_days: result.occurrences
        .filter((occurrence) => occurrence.date <= soon)
        .slice(0, 40)
        .map((occurrence) => ({ date: occurrence.date, what: maskNumbers(occurrence.description), amount: money(occurrence.amountCents), account: labels.labelOf(occurrence.accountId) })),
      overdue: plan.overdue.map((item) => ({
        what: maskNumbers(item.description),
        kind: item.kind,
        expected: money(item.expectedCents),
        expected_date: item.expectedDate,
        days_late: item.daysLate,
        account: labels.labelOf(item.accountId),
      })),
      everyday_spending_average: {
        per_month: money(plan.irregular.spendCentsPerMonth),
        usual_30_day_range: `${money(plan.irregular.spendRange.lowCents)} to ${money(plan.irregular.spendRange.highCents)}`,
        irregular_income_per_month: money(plan.irregular.incomeCentsPerMonth),
        by_category: plan.irregular.spendByCategory.slice(0, 8).map((entry) => ({ category: entry.category, per_month: money(entry.centsPerMonth) })),
      },
      ...(spendable?.applicable && {
        safe_to_spend: {
          amount: money(spendable.amountCents),
          until: spendable.untilDate,
          tightest_day: { date: spendable.lowDate, balance: money(spendable.lowBalanceCents) },
          threshold: money(spendable.thresholdCents),
          ...(spendable.reservedCents && { held_back_for_savings_goals: money(spendable.reservedCents) }),
          ...(spendable.nextIncome && { next_pay: { date: spendable.nextIncome.date, what: maskNumbers(spendable.nextIncome.description), amount: money(spendable.nextIncome.amountCents) } }),
        },
      }),
      ...(!plan.overdraftRelevant && { note: 'Cards or loans are in view, so a low balance here is not an overdraft.' }),
      method: 'Scheduled bills and pay (saved and detected, minus any already paid early) plus an average for everyday spending and irregular income, spread per day.',
    };
  }

  function debts(input: z.infer<typeof SCHEMAS.debts>) {
    const owed = debtsFrom(data.accounts, history, today);
    if (owed.length === 0) return { debts: [], note: 'No accounts are debts (cards, loans, lines of credit).' };
    const budget = input.monthly_budget === undefined ? defaultBudgetCents(owed) : toCents(input.monthly_budget);
    const strategy: PayoffStrategy = input.strategy ?? 'avalanche';
    const other: PayoffStrategy = strategy === 'avalanche' ? 'snowball' : 'avalanche';
    const describe = (plan: PayoffResult) => ({
      strategy: plan.strategy,
      monthly_budget: money(plan.monthlyBudgetCents),
      minimums_total: money(plan.minimumsCents),
      feasible: plan.feasible,
      ...(!plan.feasible && { shortfall: money(plan.shortfallCents) }),
      finishes: plan.finishes,
      ...(plan.debtFreeMonth && { debt_free_month: plan.debtFreeMonth }),
      months: plan.months,
      total_interest: money(plan.totalInterestCents),
      first_year_interest: money(plan.firstYearInterestCents),
      order: plan.perDebt.map((debt) => ({ order: debt.order, debt: labels.labelOf(debt.accountId), interest: money(debt.interestCents), ...(debt.paidOffMonth && { paid_off: debt.paidOffMonth }) })),
    });
    const extra = input.extra_per_month === undefined ? 0 : toCents(input.extra_per_month);
    return {
      debts: owed.map((debt) => ({
        debt: labels.labelOf(debt.accountId),
        owed: money(debt.owedCents),
        apr: `${(debt.aprBps / 100).toFixed(2)}%`,
        apr_source: debt.aprSource === 'set' ? 'entered by the user' : debt.aprSource === 'estimated' ? 'estimated from interest charged' : 'unknown (treated as 0%)',
        minimum: money(debt.minimumCents),
        minimum_source: debt.minimumSource === 'set' ? 'entered by the user' : 'estimated',
        recent_monthly_payment: money(debt.recentMonthlyPaymentCents),
      })),
      plan: describe(planPayoff(owed, budget, strategy, today)),
      other_strategy: describe(planPayoff(owed, budget, other, today)),
      ...(extra > 0 && { with_extra: describe(planPayoff(owed, budget + extra, strategy, today)) }),
      borrowed_on_credit_lines: creditFloats(data.accounts, history, today).map((float) => ({ account: labels.labelOf(float.accountId), borrowed: money(float.borrowedCents), draws: float.draws })),
      lenders_paid_but_not_connected: unconnectedLenders(data.accounts, history, today).map((lender) => ({
        lender: maskNumbers(lender.merchant),
        paid: money(lender.totalCents),
        payments: lender.count,
        last: lender.lastDate,
      })),
    };
  }

  function recurring() {
    const nextAfterToday = (rule: RecurringRule) => scheduleBetween(rule, addDaysISO(today, 1), addDaysISO(today, 400))[0];
    const { proposals } = analyzed();
    const occasions = planOccasions(data.rules, today);
    const goals = planGoals(data.rules, today);
    return {
      saved_rules: data.rules.filter((rule) => !isPlanned(rule)).map((rule) => ({
        what: maskNumbers(rule.description),
        amount: money(rule.amountCents),
        how_often: describeFrequency(rule.frequency),
        account: labels.labelOf(rule.accountId),
        ...(rule.category && { category: rule.category }),
        next: nextAfterToday(rule) ?? 'none scheduled',
      })),
      detected_not_saved: proposals.map((item) => ({
        what: maskNumbers(item.description),
        typical_amount: money(item.amountCents),
        how_often: item.cadenceLabel,
        account: labels.labelOf(item.accountId),
        seen: item.occurrences,
        last_paid: item.lastSeen,
        next_expected: nextAfterToday(item.rule) ?? 'unknown',
        ...(ignoredKeys.has(item.key) && { turned_off: 'The user turned this off on the Forecast page: listed, not projected.' }),
      })),
      ...(occasions.upcoming.length > 0 && {
        occasions: {
          per_year: money(occasions.annualCents),
          set_aside_this_month: money(occasions.thisMonthCents),
          set_aside_schedule: occasions.schedule.map((entry) => ({ month: entry.month, amount: money(entry.cents), for: entry.names.map(maskNumbers) })),
          note: 'Planned spending, projected on each date (the forecast counts it there, not in the everyday average). Each budget is set aside in one month before its occasion: the month before, or earlier (up to six months) when several fall close together, so no month carries several. A month that has passed is taken as done (already_set_aside).',
          upcoming: occasions.upcoming.map((item) => ({
            what: maskNumbers(item.name),
            date: item.date,
            budget: money(item.budgetCents),
            set_aside_in: item.fundMonth,
            ...(item.saved && { already_set_aside: true }),
            account: labels.labelOf(item.accountId),
          })),
        },
      }),
      ...(goals.goals.length > 0 && {
        savings_goals: {
          set_aside_this_month: money(goals.thisMonthCents),
          note: 'Each goal is one planned purchase on its date (the forecast shows the money going out then). Its target is spread evenly over the months from when it was added to the month before its date; a month that has begun is taken as set aside (the app cannot see envelopes), and safe to spend holds that much back.',
          goals: goals.goals.map((goal) => ({
            what: maskNumbers(goal.name),
            target: money(goal.targetCents),
            by: goal.date,
            account: labels.labelOf(goal.accountId),
            ...(goal.past
              ? { date_has_passed: true }
              : { this_month: money(goal.thisMonthCents), aside_by_end_of_this_month: money(goal.asideCents), months_left_after_this_one: goal.monthsLeft }),
          })),
        },
      }),
    };
  }

  function receiptItems(input: z.infer<typeof SCHEMAS.receipt_items>) {
    if (input.start && input.end) checkRange(input.start, input.end);
    const read = data.receipts.filter((receipt) => receipt.status === 'read' && (!input.start || (receipt.date ?? '') >= input.start) && (!input.end || (receipt.date ?? '9999') <= input.end));
    const words = (input.text ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const rows = read.flatMap((receipt) =>
      receipt.items
        .filter((item) => !input.category || item.category.toLowerCase() === input.category.toLowerCase())
        .filter((item) => words.every((word) => `${item.description} ${receipt.merchant ?? ''}`.toLowerCase().includes(word)))
        .map((item) => ({ date: receipt.date ?? 'unknown', store: maskNumbers(receipt.merchant ?? 'unknown store'), item: maskNumbers(item.description), quantity: item.quantity, amountCents: item.amountCents, category: item.category })),
    );
    const sum = (list: typeof rows) => list.reduce((total, row) => total + row.amountCents, 0);
    const grouped = (keyOf: (row: (typeof rows)[number]) => string) => {
      const groups = new Map<string, typeof rows>();
      for (const row of rows) groups.set(keyOf(row), [...(groups.get(keyOf(row)) ?? []), row]);
      return [...groups].map(([key, list]) => ({ key, amountCents: sum(list), items: list.length })).sort((a, b) => b.amountCents - a.amountCents);
    };
    const shown = [...rows].sort((a, b) => b.date.localeCompare(a.date)).slice(0, input.limit ?? 25);
    return {
      receipts_searched: read.length,
      matched_items: rows.length,
      total: money(sum(rows)),
      by_category: grouped((row) => row.category).slice(0, 10).map(({ key, amountCents, items }) => ({ category: key, amount: money(amountCents), items })),
      by_store: grouped((row) => row.store).slice(0, 10).map(({ key, amountCents, items }) => ({ store: key, amount: money(amountCents), items })),
      items: shown.map(({ amountCents, ...row }) => ({ ...row, amount: money(amountCents) })),
      note: `${shown.length < rows.length ? `Showing ${shown.length} of ${rows.length}; the totals cover all ${rows.length}. ` : ''}Only purchases with a saved receipt are counted.`,
    };
  }

  const handlers: Record<keyof typeof SCHEMAS, (input: never) => unknown> = {
    find_transactions: findTransactions,
    spending_summary: spendingSummary,
    balance_history: balanceHistory,
    forecast,
    debts,
    recurring,
    receipt_items: receiptItems,
    calculate: (input: z.infer<typeof SCHEMAS.calculate>) => ({ expression: input.expression, result: calculate(input.expression) }),
  };

  return {
    tools: TOOLS,
    concerns: (): ReadonlySet<Concern> => found,
    /** Runs one lookup. Bad input and failed lookups come back as errors the model can read and fix. */
    run(name: string, input: unknown): ToolOutcome {
      const schema = SCHEMAS[name as keyof typeof SCHEMAS];
      if (!schema) return { isError: true, result: { error: `There is no tool called ${name}.` } };
      const parsed = schema.safeParse(input ?? {});
      if (!parsed.success) {
        return { isError: true, result: { error: parsed.error.issues.slice(0, 5).map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ') } };
      }
      try {
        return { isError: false, result: handlers[name as keyof typeof SCHEMAS](parsed.data as never) };
      } catch (error) {
        // Only messages written for the model are passed on; anything else is not trusted to be safe.
        const message = error instanceof ToolInputError || (name === 'calculate' && error instanceof Error) ? error.message : 'The lookup failed.';
        return { isError: true, result: { error: message } };
      }
    },
  };
}
