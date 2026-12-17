import type {
  Account,
  DetectedRecurring,
  EnrichedTransaction,
  ForecastResult,
  ISODate,
  IrregularEstimate,
  NamedTransaction,
  OverdueItem,
  RecurringException,
  RecurringRule,
} from '../types';
import { endStoppedRules, stoppedSeries } from './cancellations';
import { addDaysISO, daysBetween } from './dateUtils';
import { buildForecast } from './forecast';
import { nameTransactions } from './merchantTotals';
import { findOverdue } from './overdue';
import { createPaymentMatcher, type PaymentMatcher } from './paymentMatch';
import { goalSpendWithin } from './goals';
import { occasionSpendWithin } from './occasions';
import { detectRecurringNamed, estimateIrregular, IRREGULAR_LOOKBACK_DAYS } from './recurringDetection';
import { cadenceDaysOf } from './recurrence';

/**
 * The one way a forecast is put together — shared by the Forecast page, the
 * calendar's safe-to-spend figure and the server's alerts, so all three
 * always tell the same story.
 *
 * Two steps, so a view can change cheaply:
 *
 *   analyzeHistory — name every transaction, find what repeats, link saved
 *     rules to the payees they stand for, and drop what has stopped. The
 *     expensive part; it does not depend on which accounts are in view.
 *   projectPlan — narrow to the accounts in view (checking alone predicts
 *     overdrafts; everything together is a net-worth view), project saved
 *     rules and the proposals not turned off, and average the rest.
 *
 * Every payment is counted once: a payee a saved rule stands for is not
 * proposed again, and neither its payments nor a projected proposal's are
 * also averaged in as everyday spending. A proposal the user turned off is
 * listed but not projected, so its payments ARE averaged in — the money
 * still moves, it just has no schedule.
 */

export interface ForecastPlanInput {
  accounts: Account[];
  /** History, plus any future-dated rows already on the books. */
  transactions: EnrichedTransaction[];
  rules: RecurringRule[];
  exceptions: RecurringException[];
  today: ISODate;
  months: number;
  /** Limit to these accounts; all accounts when omitted. */
  accountIds?: ReadonlySet<number>;
  /** Proposals the user turned off (their series keys): listed, never projected. */
  ignoredKeys?: ReadonlySet<string>;
  /**
   * Payees the user cancelled (Subscriptions › I cancelled it): series key →
   * the day (services/cancellations.ts). Neither a saved rule nor a proposal
   * for one is projected past its last charge, and its past payments are not
   * averaged in as irregular — they won't come back.
   */
  cancelled?: ReadonlyMap<string, ISODate>;
  /** Leave out the averaged, undated part — what is actually scheduled, nothing more. */
  committedOnly?: boolean;
  /** Skip the overdue scan (a caller that only wants the balances). Default: included. */
  withOverdue?: boolean;
  /**
   * Pretend items to project on top of the plan (services/whatIf.ts) — never
   * saved, never matched to a payee, never overdue: only the balances and
   * months change.
   */
  whatIf?: RecurringRule[];
}

export interface HistoryAnalysis {
  today: ISODate;
  accounts: Account[];
  transactions: NamedTransaction[];
  rules: RecurringRule[];
  exceptions: RecurringException[];
  /** Repeating payees no saved rule stands for, still active — biggest monthly impact first. */
  proposals: DetectedRecurring[];
  /** The payee series saved rules stand for. */
  savedSeries: ReadonlySet<string>;
  matcher: PaymentMatcher;
}

interface ForecastPlan {
  /** Proposals not yet saved as rules (turned-off ones included), biggest monthly impact first. */
  detected: DetectedRecurring[];
  irregular: IrregularEstimate;
  forecast: ForecastResult;
  /** True when every account in view holds money — so a low point means an overdraft. */
  overdraftRelevant: boolean;
  /** Bills and pay that should have happened by now and have not. */
  overdue: OverdueItem[];
}

const NO_IRREGULAR: IrregularEstimate = {
  incomeCentsPerMonth: 0,
  spendCentsPerMonth: 0,
  internalNetCentsPerMonth: 0,
  spendByCategory: [],
  spendRange: { lowCents: 0, highCents: 0 },
};

/** Deposit or debt; inferred from the balance sign when the account does not say. */
export const kindOf = (account: Account) => account.kind ?? (account.startingBalanceCents < 0 ? 'debt' : 'deposit');

/**
 * Still happening? A series silent for more than two of its own cycles (plus
 * a week) has stopped — a roommate who moved out, a cancelled plan — and
 * predicting it would be predicting money that will not move.
 */
const isActive = (item: DetectedRecurring, today: ISODate): boolean =>
  daysBetween(item.lastSeen, today) <= 2 * cadenceDaysOf(item.rule.frequency) + 7;

export function analyzeHistory(input: Pick<ForecastPlanInput, 'accounts' | 'transactions' | 'rules' | 'exceptions' | 'today'>): HistoryAnalysis {
  const { today } = input;
  const transactions = nameTransactions(input.transactions);
  // Only what has happened says what repeats; a row dated next week is a plan, not a pattern.
  const active = detectRecurringNamed(transactions.filter((tx) => tx.date <= today)).filter((item) => isActive(item, today));
  const matcher = createPaymentMatcher({
    rules: [...input.rules, ...active.map((item) => item.rule)],
    transactions,
    today,
    knownSeries: new Map(active.map((item) => [item.rule.id!, item.key])),
  });
  // A payee a saved rule stands for is part of the forecast already — found by its history, not
  // its name, so "Rent" covers the property manager's bank text and a renamed payee stays covered.
  const savedSeries = new Set(input.rules.flatMap((rule) => (rule.id === undefined ? [] : [matcher.seriesOf(rule.id) ?? ''])).filter(Boolean));
  return {
    today,
    accounts: input.accounts,
    transactions,
    rules: input.rules,
    exceptions: input.exceptions,
    proposals: active.filter((item) => !savedSeries.has(item.key)),
    savedSeries,
    matcher,
  };
}

export function projectPlan(
  analysis: HistoryAnalysis,
  options: Pick<ForecastPlanInput, 'months' | 'accountIds' | 'ignoredKeys' | 'cancelled' | 'committedOnly' | 'withOverdue' | 'whatIf'>,
): ForecastPlan {
  const { months, accountIds, ignoredKeys, cancelled, committedOnly = false, withOverdue = true, whatIf = [] } = options;
  const { today } = analysis;
  const inView = <T extends { accountId: number }>(rows: T[]) => (accountIds ? rows.filter((row) => accountIds.has(row.accountId)) : rows);

  const accounts = accountIds ? analysis.accounts.filter((account) => account.id !== undefined && accountIds.has(account.id)) : analysis.accounts;
  const transactions = inView(analysis.transactions);
  const stopped = cancelled ? stoppedSeries(cancelled, analysis.transactions) : new Map<string, ISODate>();
  const rules = endStoppedRules(inView(analysis.rules), analysis.matcher.seriesOf, stopped);
  const detected = inView(analysis.proposals);
  const projected = detected.filter((item) => !ignoredKeys?.has(item.key) && !stopped.has(item.key));

  const explained = new Set([...analysis.savedSeries, ...projected.map((item) => item.key), ...stopped.keys()]);
  // Occasions and savings goals are projected on their own days; what they cost in the lookback comes out of the everyday average.
  const lookbackStart = addDaysISO(today, -IRREGULAR_LOOKBACK_DAYS + 1);
  const planned = occasionSpendWithin(rules, lookbackStart, today) + goalSpendWithin(rules, lookbackStart, today);
  const irregular = committedOnly ? NO_IRREGULAR : estimateIrregular(transactions, explained, today, IRREGULAR_LOOKBACK_DAYS, planned);
  const forecast = buildForecast({
    accounts,
    transactions,
    rules: [...rules, ...projected.map((item) => item.rule), ...whatIf],
    exceptions: analysis.exceptions,
    today,
    months,
    variableSpendCentsPerMonth: irregular.spendCentsPerMonth,
    variableIncomeCentsPerMonth: irregular.incomeCentsPerMonth,
    variableInternalNetCentsPerMonth: irregular.internalNetCentsPerMonth,
    reconcile: analysis.matcher.reconcile,
  });

  const overdue = withOverdue ? findOverdue({ rules, exceptions: analysis.exceptions, detected: projected, transactions, today, matcher: analysis.matcher }) : [];
  return {
    detected,
    irregular,
    forecast,
    overdraftRelevant: accounts.length > 0 && accounts.every((account) => kindOf(account) === 'deposit'),
    overdue,
  };
}

export function planForecast(input: ForecastPlanInput): ForecastPlan {
  return projectPlan(analyzeHistory(input), input);
}
