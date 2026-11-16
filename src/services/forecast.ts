import type { Account, EnrichedTransaction, ForecastMonth, ForecastResult, ISODate, Occurrence, RecurringException, RecurringRule } from '../types';
import { computeDailySummaries } from './balance';
import { isInternalCategory } from './categories';
import { addDaysISO, addMonthsISO, daysBetween, monthEndISO, monthStartISO } from './dateUtils';
import { nameTransactions } from './merchantTotals';
import { createPaymentMatcher } from './paymentMatch';
import { projectFutureOccurrences } from './recurrence';

/**
 * Lays out what is expected to come in and go out over the months ahead.
 *
 * It does no projecting of its own: occurrences come from the recurrence
 * engine and balances from the running-balance engine, the same two the
 * calendar uses, so the forecast and the calendar can never disagree.
 *
 * Income and expense totals exclude moves between the user's own accounts
 * and credit-card payments — the same rule the reports use, so a card
 * payment is not counted as spending on top of the purchases it settles.
 * The balance line includes everything, because every one of those moves
 * really does leave the checking account on its day. That is the number
 * that predicts an overdraft.
 */

interface ForecastInput {
  accounts: Account[];
  /** Every transaction through the end of the horizon (past and future-dated). */
  transactions: EnrichedTransaction[];
  /** Saved rules plus any unsaved proposals to include. */
  rules: RecurringRule[];
  exceptions: RecurringException[];
  today: ISODate;
  /** How many months ahead, including the rest of this one. */
  months: number;
  /** Non-repeating spending and income per month — see estimateIrregular. */
  variableSpendCentsPerMonth?: number;
  variableIncomeCentsPerMonth?: number;
  /** Non-repeating own-account moves (signed): balance only, never income or spending. */
  variableInternalNetCentsPerMonth?: number;
  /** Drops occurrences real payments already covered (see createPaymentMatcher); built from the rules when absent. */
  reconcile?: (occurrences: Occurrence[]) => Occurrence[];
}

interface MonthAccumulator {
  incomeCents: number;
  expenseCents: number;
  /** Signed: money moved between the user's own accounts. */
  transfersCents: number;
}

/**
 * What already happened this month, in the accounts in view: income and
 * spending (moves between the user's own accounts apart), and the net — the
 * balance's change since the month began.
 */
function monthSoFar(transactions: EnrichedTransaction[], monthStart: ISODate, today: ISODate): NonNullable<ForecastMonth['actual']> {
  const actual = { through: today, incomeCents: 0, expenseCents: 0, transfersNetCents: 0, netCents: 0 };
  for (const transaction of transactions) {
    if (transaction.date < monthStart || transaction.date > today) continue;
    actual.netCents += transaction.amountCents;
    if (isInternalCategory(transaction.effectiveCategory)) actual.transfersNetCents += transaction.amountCents;
    else if (transaction.amountCents >= 0) actual.incomeCents += transaction.amountCents;
    else actual.expenseCents -= transaction.amountCents;
  }
  return actual;
}

export function buildForecast(input: ForecastInput): ForecastResult {
  const {
    accounts,
    transactions,
    rules,
    exceptions,
    today,
    months,
    variableSpendCentsPerMonth = 0,
    variableIncomeCentsPerMonth = 0,
    variableInternalNetCentsPerMonth = 0,
  } = input;
  const horizonEnd = monthEndISO(addMonthsISO(monthStartISO(today), months - 1));
  const tomorrow = addDaysISO(today, 1);

  // A bill already paid a few days early must not come out a second time.
  const reconcile = input.reconcile ?? createPaymentMatcher({ rules, transactions: nameTransactions(transactions), today }).reconcile;
  const occurrences: Occurrence[] = reconcile(projectFutureOccurrences(rules, exceptions, today, tomorrow, horizonEnd));
  const summaries = computeDailySummaries({ accounts, transactions, occurrences, rangeStart: today, rangeEnd: horizonEnd });

  // Everyday spending is spread evenly rather than pinned to dates: it is an
  // average, and pretending to know the day would be false precision.
  const dailyVariable = variableSpendCentsPerMonth / 30;
  const dailyIrregularIncome = variableIncomeCentsPerMonth / 30;
  const dailyInternal = variableInternalNetCentsPerMonth / 30;
  // Each average, accumulated from tomorrow to `date` and rounded as a running total — so a month's
  // share is the difference of two totals, and the months' shares add up to the balance's drift exactly.
  const accrued = (perDay: number, date: ISODate) => Math.round(perDay * Math.max(0, daysBetween(today, date)));
  // Net daily drift from the averaged, undated part of the picture.
  const driftAt = (date: ISODate) => accrued(dailyVariable, date) - accrued(dailyIrregularIncome, date) - accrued(dailyInternal, date);

  const totals = new Map<string, MonthAccumulator>();
  const add = (date: ISODate, amountCents: number, category: string | undefined) => {
    const month = date.slice(0, 7);
    const accumulator = totals.get(month) ?? { incomeCents: 0, expenseCents: 0, transfersCents: 0 };
    // Moves between the user's own accounts are neither income nor spending, but they move the balance.
    if (isInternalCategory(category)) accumulator.transfersCents += amountCents;
    else if (amountCents >= 0) accumulator.incomeCents += amountCents;
    else accumulator.expenseCents += -amountCents;
    totals.set(month, accumulator);
  };

  for (const occurrence of occurrences) add(occurrence.date, occurrence.amountCents, occurrence.category);
  // Anything already on the books for a future date counts too.
  for (const transaction of transactions) {
    if (transaction.date > today && transaction.date <= horizonEnd) {
      add(transaction.date, transaction.amountCents, transaction.effectiveCategory);
    }
  }

  const forecastMonths: ForecastMonth[] = [];
  let low: { date: ISODate; balanceCents: number } | null = null;
  const days: { date: ISODate; balanceCents: number }[] = [];
  for (const [date, summary] of summaries) {
    if (date >= today) days.push({ date, balanceCents: summary.endBalanceCents - driftAt(date) });
  }
  days.sort((a, b) => a.date.localeCompare(b.date));

  for (let offset = 0; offset < months; offset += 1) {
    const monthStart = addMonthsISO(monthStartISO(today), offset);
    const month = monthStart.slice(0, 7);
    const monthEnd = monthEndISO(monthStart);
    const accumulator = totals.get(month) ?? { incomeCents: 0, expenseCents: 0, transfersCents: 0 };
    // Today has happened: its transactions are in the balance. Only the days after it are forecast —
    // the days the balance projection spreads the averages over, so the row and the balance agree.
    const before = monthStart > today ? addDaysISO(monthStart, -1) : today;
    const share = (perDay: number) => accrued(perDay, monthEnd) - accrued(perDay, before);
    const variableForMonth = share(dailyVariable);
    const irregularIncomeForMonth = share(dailyIrregularIncome);

    // Only days from today onward are a forecast; earlier ones already happened.
    let endBalanceCents = 0;
    let lowBalanceCents: number | null = null;
    let lowDate = monthStart;
    for (const [date, summary] of summaries) {
      if (date.slice(0, 7) !== month || date < today) continue;
      const projected = summary.endBalanceCents - driftAt(date);
      endBalanceCents = projected;
      if (lowBalanceCents === null || projected < lowBalanceCents) {
        lowBalanceCents = projected;
        lowDate = date;
      }
    }
    if (lowBalanceCents === null) continue; // wholly in the past

    const incomeCents = accumulator.incomeCents + irregularIncomeForMonth;
    const expenseCents = accumulator.expenseCents + variableForMonth;
    const transfersNetCents = accumulator.transfersCents + share(dailyInternal);
    forecastMonths.push({
      month,
      monthEnd: monthEnd > horizonEnd ? horizonEnd : monthEnd,
      ...(month === today.slice(0, 7) && { actual: monthSoFar(transactions, monthStart, today) }),
      incomeCents,
      recurringIncomeCents: accumulator.incomeCents,
      irregularIncomeCents: irregularIncomeForMonth,
      expenseCents,
      recurringExpenseCents: accumulator.expenseCents,
      variableSpendCents: variableForMonth,
      transfersNetCents,
      // Everything that moves the balance: it is exactly the end balance minus the one before.
      netCents: incomeCents - expenseCents + transfersNetCents,
      endBalanceCents,
      lowBalanceCents,
      lowDate,
    });
    if (low === null || lowBalanceCents < low.balanceCents) low = { date: lowDate, balanceCents: lowBalanceCents };
  }

  return {
    months: forecastMonths,
    startBalanceCents: summaries.get(today)?.endBalanceCents ?? 0,
    low: low ?? { date: today, balanceCents: 0 },
    horizonEnd,
    days,
    occurrences,
  };
}
