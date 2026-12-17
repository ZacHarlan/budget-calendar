import type { Account, ForecastAccuracy, ForecastAccuracyMonth, ISODate, RecurringRule, Transaction } from '../types';
import { computeDailySummaries } from './balance';
import { addDaysISO, addMonthsISO, monthEndISO, monthStartISO } from './dateUtils';
import { nameTransactions } from './merchantTotals';
import { analyzeHistory, projectPlan, type ForecastPlanInput } from './planForecast';

/**
 * How right has the forecast been? A backtest: for each of the last few
 * complete months, what the Forecast page would have said on the day before
 * the month began, beside what then happened.
 *
 * "What it would have said" is the one forecast composition (planForecast.ts:
 * analyzeHistory → projectPlan) run as if today were that day — only the
 * transactions dated on or before it, the saved rules of the time, the same
 * exceptions, accounts in view and turned-off proposals; each account's
 * balance on that day is its real one, worked back from today's. "What happened" is the running
 * balance (balance.ts) over the real transactions, the same math the calendar
 * draws. Nothing is stored and no model is asked: it is worked out again from
 * the data the page already has.
 *
 * Saved rules are taken as they stood on the as-of day, as near as the data
 * can tell: a rule saved after it (by `createdAt`, the day the row was
 * written; UTC, so a day either side) is left out, and its payee is then
 * proposed from the history, as the page would have done. This matters: a
 * rule saved from a proposal starts at its last payment, so kept, it would
 * project nothing in earlier months and its bills would vanish from the
 * backtest. A rule whose `createdAt` can't be read is kept only if it had
 * started by then. Known leaks, accepted: a rule edited since (amount, day)
 * and every exception are used as they are now, and `createdAt` is not proof
 * of when the user knew of a bill — a rule written after the as-of day for a
 * bill already known can make an old month look a little worse, and a rule
 * whose `createdAt` reads earlier than the truth a little better.
 */

/** Everything analyzeHistory takes, passed through as is (so a new input reaches the backtest without changes here). */
type HistoryInput = Parameters<typeof analyzeHistory>[0];

type ForecastAccuracyInput = HistoryInput &
  Pick<ForecastPlanInput, 'accountIds' | 'ignoredKeys' | 'cancelled'> & {
    /** How many complete months to judge. Default 3. */
    count?: number;
  };

const ACCURACY_MONTHS = 3;

/** The last `count` complete months before `today` ("YYYY-MM"), oldest first. */
export function completeMonthsBefore(today: ISODate, count: number): string[] {
  const thisMonth = monthStartISO(today);
  return Array.from({ length: count }, (_, i) => addMonthsISO(thisMonth, i - count).slice(0, 7));
}

/** The saved rules that existed on `asOf` (see the note above). */
function rulesSavedBy(rules: RecurringRule[], asOf: ISODate): RecurringRule[] {
  return rules.filter((rule) => {
    const made = (rule.createdAt ?? '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(made) ? made <= asOf : rule.startDate <= asOf;
  });
}

/** Each account's real end-of-day balance on `date`, by the running-balance math, as the account's own anchor. */
function anchoredAt(accounts: Account[], byAccount: Map<number, Transaction[]>, date: ISODate): Account[] {
  return accounts.map((account) => {
    const transactions = account.id === undefined ? [] : (byAccount.get(account.id) ?? []);
    const day = computeDailySummaries({ accounts: [account], transactions, occurrences: [], rangeStart: date, rangeEnd: date }).get(date);
    return { ...account, startingBalanceCents: day?.endBalanceCents ?? account.startingBalanceCents, startingBalanceDate: date };
  });
}

/**
 * The backtest, ready to judge one month at a time: each month is a full
 * analyzeHistory over the history up to its as-of day (the costly step), so a
 * page can judge them one by one between paints.
 */
export function createBacktest(input: ForecastAccuracyInput): { months: string[]; judge: (month: string) => ForecastAccuracyMonth } {
  const { accountIds, ignoredKeys, cancelled, count = ACCURACY_MONTHS, ...rest } = input;
  // Named once, as the page names them today (naming parses every description — the costly part — and the
  // turned-off proposals' keys are made from today's names). Rows already named pass through untouched.
  const history = { ...rest, transactions: nameTransactions(rest.transactions) };
  const inView = history.accounts.filter((account) => account.id !== undefined && (!accountIds || accountIds.has(account.id)));
  const viewIds = new Set(inView.map((account) => account.id!));

  const byAccount = new Map<number, Transaction[]>();
  const firstDate = new Map<number, ISODate>();
  for (const transaction of history.transactions) {
    const rows = byAccount.get(transaction.accountId);
    if (rows) rows.push(transaction);
    else byAccount.set(transaction.accountId, [transaction]);
    const first = firstDate.get(transaction.accountId);
    if (first === undefined || transaction.date < first) firstDate.set(transaction.accountId, transaction.date);
  }
  const viewTransactions = history.transactions.filter((transaction) => viewIds.has(transaction.accountId));

  const judge = (month: string): ForecastAccuracyMonth => {
    const monthStart = `${month}-01`;
    const monthEnd = monthEndISO(monthStart);
    const asOf = addDaysISO(monthStart, -1);

    // An account whose history starts after the as-of day was not connected yet: the forecast then
    // could not have known it, so comparing would blame the forecast for money it never saw.
    // (An account with no transactions at all never moved; it is the same in both figures.)
    if (inView.length === 0) return { month, asOf, judgeable: false, reason: 'no-history' };
    if (inView.some((account) => (firstDate.get(account.id!) ?? asOf) > asOf)) return { month, asOf, judgeable: false, reason: 'connected-later' };
    if (!viewTransactions.some((transaction) => transaction.date <= asOf)) return { month, asOf, judgeable: false, reason: 'no-history' };

    // As if today were the as-of day: its balances, and only what had happened by then.
    // Every account is re-anchored (not only those in view): analyzeHistory sees them all, as on the page.
    const analysis = analyzeHistory({
      ...history,
      accounts: anchoredAt(history.accounts, byAccount, asOf),
      transactions: history.transactions.filter((transaction) => transaction.date <= asOf),
      rules: rulesSavedBy(history.rules, asOf),
      today: asOf,
    });
    // Only what had been cancelled by then: a subscription cancelled later was still expected that day.
    const cancelledBy = cancelled && new Map([...cancelled].filter(([, on]) => on <= asOf));
    const plan = projectPlan(analysis, { months: 2, accountIds, ignoredKeys, cancelled: cancelledBy, withOverdue: false });
    const expected = plan.forecast.months.find((row) => row.month === month);
    if (!expected) return { month, asOf, judgeable: false, reason: 'no-history' };

    // What happened: the real end-of-day balances through the month, nothing projected.
    const actualDays = [...computeDailySummaries({ accounts: inView, transactions: viewTransactions, occurrences: [], rangeStart: monthStart, rangeEnd: monthEnd }).values()];
    const actualEndCents = actualDays[actualDays.length - 1]!.endBalanceCents;
    const actualLowCents = Math.min(...actualDays.map((day) => day.endBalanceCents));

    return {
      month,
      asOf,
      judgeable: true,
      expectedEndCents: expected.endBalanceCents,
      actualEndCents,
      offByCents: actualEndCents - expected.endBalanceCents,
      expectedLowCents: expected.lowBalanceCents,
      actualLowCents,
    };
  };

  return { months: completeMonthsBefore(history.today, count), judge };
}

/** The months judged, with the average size of the month-end miss over those that could be judged. */
export function summarizeAccuracy(months: ForecastAccuracyMonth[]): ForecastAccuracy {
  const misses = months.flatMap((month) => (month.judgeable ? [Math.abs(month.offByCents)] : []));
  const averageOffCents = misses.length === 0 ? null : Math.round(misses.reduce((sum, miss) => sum + miss, 0) / misses.length);
  return { months, averageOffCents };
}

/** Every month at once (tests, and any caller that need not keep a page responsive). */
export function forecastAccuracy(input: ForecastAccuracyInput): ForecastAccuracy {
  const backtest = createBacktest(input);
  return summarizeAccuracy(backtest.months.map(backtest.judge));
}
