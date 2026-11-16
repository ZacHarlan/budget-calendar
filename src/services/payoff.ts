import type { Account, CreditFloat, EnrichedTransaction, ISODate, PayoffDebt, PayoffResult, PayoffStrategy, UnconnectedLender } from '../types';
import { computeDailySummaries } from './balance';
import { addDaysISO, addMonthsISO, dayIndex, daysBetween, monthStartISO } from './dateUtils';
import { nameTransactions } from './merchantTotals';
import { kindOf } from './planForecast';

/**
 * Getting out of debt, month by month.
 *
 * Each debt's rate and minimum come from what the user set, or are
 * estimated from the account's own history — and the plan says which. A
 * rate is read off the interest actually charged; a minimum off a loan's
 * steady monthly payment, or the usual card formula (1% of the balance plus
 * the month's interest).
 *
 * The simulation pays every minimum, then puts everything left of the
 * monthly budget on one target: the highest rate first (avalanche — least
 * interest) or the smallest balance first (snowball — quickest wins). A
 * debt that clears frees its minimum for the next target.
 */

const LOOKBACK_DAYS = 90;
const CARD_MINIMUM_FLOOR_CENTS = 2_500;
const CARD_MINIMUM_PERCENT = 0.01;
/** 50 years: a plan that has not finished by then never will at this budget. */
const MAX_MONTHS = 600;
/** No card charges more than this; an estimate above it is a misreading (e.g. right after a paydown). */
const MAX_ESTIMATED_APR_BPS = 6_000;
/** Payments this close together are one payment made in parts; the same for one statement's interest lines. */
const SAME_EVENT_DAYS = 3;
const INTEREST_PATTERN = /interest/i;
const CREDIT_CARD_PAYMENTS = 'Credit Card Payments';

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
};

/** Transactions grouped into events: rows within a few days of the previous one are one event. */
function events(rows: EnrichedTransaction[]): { date: ISODate; cents: number }[] {
  const grouped: { date: ISODate; cents: number; last: number }[] = [];
  for (const tx of [...rows].sort((a, b) => a.date.localeCompare(b.date))) {
    const day = dayIndex(tx.date);
    const current = grouped.at(-1);
    if (current && day - current.last <= SAME_EVENT_DAYS) {
      current.cents += tx.amountCents;
      current.last = day;
    } else grouped.push({ date: tx.date, cents: tx.amountCents, last: day });
  }
  return grouped.map(({ date, cents }) => ({ date, cents }));
}

/**
 * Annual rate from the interest actually charged, each charge read against
 * what was owed when it was charged — not against today's balance, which
 * after a big paydown would make 30% look like 300%. Capped at what cards
 * actually charge.
 */
function estimateAprBps(owedCents: number, rows: EnrichedTransaction[]): number | null {
  const charges = events(rows.filter((tx) => tx.amountCents < 0 && INTEREST_PATTERN.test(tx.description)));
  const rates = charges.flatMap((charge) => {
    // What was owed going into the charge: today's balance, with everything since (the charge included) undone.
    const since = rows.filter((tx) => tx.date >= charge.date).reduce((sum, tx) => sum + tx.amountCents, 0);
    const owedBefore = owedCents + since;
    return owedBefore > 0 ? [(-charge.cents * 12 * 10_000) / owedBefore] : [];
  });
  if (rates.length === 0) return null;
  return Math.min(MAX_ESTIMATED_APR_BPS, Math.round(median(rates)));
}

/**
 * A fixed loan payment when the account has one — steady payments and no
 * purchases — as a monthly amount; otherwise the card formula. Payments are
 * taken one by one (a payment split in two is one), never bucketed by
 * calendar month: an autopay that posts early across a month boundary
 * would otherwise look like two payments one month and none the next.
 */
function estimateMinimumCents(owedCents: number, aprBps: number, rows: EnrichedTransaction[]): number {
  const payments = events(rows.filter((tx) => tx.amountCents > 0));
  const purchases = rows.some((tx) => tx.amountCents < 0 && !INTEREST_PATTERN.test(tx.description) && !/fee/i.test(tx.description));
  const amounts = payments.map((payment) => payment.cents);
  const steady = amounts.length >= 2 && Math.max(...amounts) <= Math.min(...amounts) * 1.1;
  if (!purchases && steady) {
    const gaps = payments.slice(1).map((payment, i) => daysBetween(payments[i]!.date, payment.date));
    const gap = median(gaps);
    // Monthly payments are the minimum as they stand; anything more often is scaled to a month.
    return gap >= 25 ? median(amounts) : Math.round((median(amounts) * 30) / Math.max(1, gap));
  }
  const interest = (owedCents * aprBps) / 10_000 / 12;
  return Math.max(CARD_MINIMUM_FLOOR_CENTS, Math.round(owedCents * CARD_MINIMUM_PERCENT + interest));
}

/** Every debt account that still owes something, with its terms. */
export function debtsFrom(accounts: Account[], transactions: EnrichedTransaction[], today: ISODate): PayoffDebt[] {
  const since = addDaysISO(today, -LOOKBACK_DAYS);
  return accounts
    .filter((account) => account.id !== undefined && kindOf(account) === 'debt')
    .flatMap((account): PayoffDebt[] => {
      // The planner works in amounts owed: a card at −$1,200.00 owes $1,200.00.
      const owedCents = -balanceOf(account, transactions, today);
      if (owedCents <= 0) return [];
      const rows = transactions.filter((tx) => tx.accountId === account.id && tx.date >= since && tx.date <= today);
      const estimatedApr = estimateAprBps(owedCents, rows);
      // Averaged over the history this account actually has: a card connected six weeks ago has six
      // weeks of payments, and dividing them by a full 90 days would halve the pace.
      const firstSeen = transactions.filter((tx) => tx.accountId === account.id).reduce<ISODate | null>((first, tx) => (!first || tx.date < first ? tx.date : first), null);
      const observedDays = Math.max(30, Math.min(LOOKBACK_DAYS, firstSeen ? daysBetween(firstSeen, today) + 1 : LOOKBACK_DAYS));
      const aprBps = account.aprBps ?? estimatedApr ?? 0;
      return [
        {
          accountId: account.id!,
          name: account.name,
          owedCents,
          aprBps,
          aprSource: account.aprBps !== undefined ? 'set' : estimatedApr !== null ? 'estimated' : 'unknown',
          minimumCents: account.minimumPaymentCents ?? estimateMinimumCents(owedCents, aprBps, rows),
          minimumSource: account.minimumPaymentCents !== undefined ? 'set' : 'estimated',
          recentMonthlyPaymentCents: Math.round((rows.reduce((sum, tx) => sum + Math.max(0, tx.amountCents), 0) * 30) / observedDays),
        },
      ];
    });
}

/** Today's balance, from the running-balance engine (never counting a future-dated row). */
function balanceOf(account: Account, transactions: EnrichedTransaction[], today: ISODate): number {
  return computeDailySummaries({ accounts: [account], transactions, occurrences: [], rangeStart: today, rangeEnd: today }).get(today)?.endBalanceCents ?? 0;
}

/**
 * A credit line at zero that is nonetheless being drawn and repaid — money
 * borrowed between paydays. Invisible in a balance, obvious in the history.
 */
export function creditFloats(accounts: Account[], transactions: EnrichedTransaction[], today: ISODate): CreditFloat[] {
  const since = addDaysISO(today, -LOOKBACK_DAYS);
  return accounts
    .filter((account) => account.id !== undefined && kindOf(account) === 'debt' && -balanceOf(account, transactions, today) <= 0)
    .flatMap((account): CreditFloat[] => {
      const rows = transactions.filter((tx) => tx.accountId === account.id && tx.date >= since && tx.date <= today);
      const draws = rows.filter((tx) => tx.amountCents < 0 && !INTEREST_PATTERN.test(tx.description));
      if (draws.length < 3) return [];
      const borrowedCents = draws.reduce((sum, tx) => sum - tx.amountCents, 0);
      return [{ accountId: account.id!, name: account.name, borrowedCents, draws: draws.length }];
    });
}

/** Round up to the next $50 — a budget people would actually set. */
const roundUp50 = (cents: number) => Math.ceil(cents / 5_000) * 5_000;

/**
 * The monthly budget a plan starts from: the pace already being paid, never
 * below what the minimums demand. One rule, so Plan › Debt payoff and the Monday
 * email name the same debt-free month.
 */
export function defaultBudgetCents(debts: PayoffDebt[]): number {
  const minimums = debts.reduce((sum, debt) => sum + Math.min(debt.minimumCents, debt.owedCents), 0);
  const pace = debts.reduce((sum, debt) => sum + debt.recentMonthlyPaymentCents, 0);
  return roundUp50(Math.max(minimums, pace));
}

/** The order extra money goes in. */
function targetOrder(debts: PayoffDebt[], strategy: PayoffStrategy): PayoffDebt[] {
  return [...debts].sort((a, b) =>
    strategy === 'avalanche' ? b.aprBps - a.aprBps || a.owedCents - b.owedCents : a.owedCents - b.owedCents || b.aprBps - a.aprBps,
  );
}

export function planPayoff(debts: PayoffDebt[], monthlyBudgetCents: number, strategy: PayoffStrategy, today: ISODate): PayoffResult {
  const minimumsCents = debts.reduce((sum, debt) => sum + Math.min(debt.minimumCents, debt.owedCents), 0);
  const order = targetOrder(debts, strategy);
  const base = { strategy, monthlyBudgetCents, minimumsCents };

  const none = { months: 0, totalInterestCents: 0, firstYearInterestCents: 0, perDebt: [], schedule: [] };
  if (debts.length === 0) return { ...base, ...none, feasible: true, shortfallCents: 0, finishes: true };
  if (monthlyBudgetCents < minimumsCents) return { ...base, ...none, feasible: false, shortfallCents: minimumsCents - monthlyBudgetCents, finishes: false };

  const owed = new Map(debts.map((debt) => [debt.accountId, debt.owedCents]));
  const interest = new Map(debts.map((debt) => [debt.accountId, 0]));
  const paidOffIn = new Map<number, string>();
  const firstMonth = addMonthsISO(monthStartISO(today), 1);
  const totalOwed = () => [...owed.values()].reduce((sum, cents) => sum + Math.max(0, cents), 0);
  const totalInterest = () => [...interest.values()].reduce((sum, cents) => sum + cents, 0);
  let month = 0;
  let firstYearInterestCents = 0;
  let owedAYearAgo = totalOwed();
  const schedule: PayoffResult['schedule'] = [];

  while (totalOwed() > 0 && month < MAX_MONTHS) {
    const label = addMonthsISO(firstMonth, month).slice(0, 7);
    // Interest first, on what is owed going into the month.
    for (const debt of debts) {
      const balance = owed.get(debt.accountId)!;
      if (balance <= 0) continue;
      const charged = Math.round((balance * debt.aprBps) / 10_000 / 12);
      owed.set(debt.accountId, balance + charged);
      interest.set(debt.accountId, interest.get(debt.accountId)! + charged);
    }
    // Every minimum, then everything left on the target.
    let left = monthlyBudgetCents;
    for (const debt of debts) {
      const balance = owed.get(debt.accountId)!;
      const payment = Math.min(balance, debt.minimumCents);
      owed.set(debt.accountId, balance - payment);
      left -= payment;
    }
    for (const debt of order) {
      if (left <= 0) break;
      const balance = owed.get(debt.accountId)!;
      const payment = Math.min(balance, left);
      owed.set(debt.accountId, balance - payment);
      left -= payment;
    }
    for (const debt of debts) if (owed.get(debt.accountId)! <= 0 && !paidOffIn.has(debt.accountId)) paidOffIn.set(debt.accountId, label);
    schedule.push({ month: label, owedCents: Object.fromEntries(debts.map((debt) => [debt.accountId, Math.max(0, owed.get(debt.accountId)!)])) });
    month += 1;
    if (month === 12) firstYearInterestCents = totalInterest();
    // A year in which what is owed did not go down means it never will: interest has overtaken the payments.
    if (month % 12 === 0) {
      if (totalOwed() >= owedAYearAgo) break;
      owedAYearAgo = totalOwed();
    }
  }

  const finishes = totalOwed() <= 0;
  return {
    ...base,
    feasible: true,
    shortfallCents: 0,
    months: month,
    totalInterestCents: totalInterest(),
    firstYearInterestCents: month < 12 ? totalInterest() : firstYearInterestCents,
    finishes,
    schedule,
    ...(finishes && { debtFreeMonth: addMonthsISO(firstMonth, month - 1).slice(0, 7) }),
    perDebt: order.map((debt, index) => ({
      accountId: debt.accountId,
      name: debt.name,
      order: index + 1,
      interestCents: interest.get(debt.accountId)!,
      ...(paidOffIn.has(debt.accountId) && { paidOffMonth: paidOffIn.get(debt.accountId)! }),
    })),
  };
}

/**
 * Lenders being paid from an account that holds money, with no connected
 * account of their own — so the plan cannot see what is owed to them.
 */
/** The card credits a payment and the bank debits it on different days: this far apart is still one payment. */
const SAME_PAYMENT_DAYS = 7;

export function unconnectedLenders(accounts: Account[], transactions: EnrichedTransaction[], today: ISODate): UnconnectedLender[] {
  const since = addDaysISO(today, -LOOKBACK_DAYS);
  const deposits = new Set(accounts.filter((a) => kindOf(a) === 'deposit').map((a) => a.id));
  const debts = accounts.filter((a) => kindOf(a) === 'debt');
  const debtNames = debts.map((a) => a.name.toLowerCase());
  const debtIds = new Set(debts.map((a) => a.id));
  // A payment received on a connected card: the other side of a payment from checking.
  const cardCredits = transactions.filter((tx) => debtIds.has(tx.accountId) && tx.amountCents > 0);
  const landsOnACard = (payment: EnrichedTransaction) =>
    cardCredits.some((credit) => credit.amountCents === -payment.amountCents && Math.abs(dayIndex(credit.date) - dayIndex(payment.date)) <= SAME_PAYMENT_DAYS);

  const paid = new Map<string, { totalCents: number; count: number; lastDate: ISODate; reachesACard: boolean }>();
  const payments = transactions.filter(
    (tx) => deposits.has(tx.accountId) && tx.date >= since && tx.date <= today && tx.amountCents < 0 && tx.effectiveCategory === CREDIT_CARD_PAYMENTS,
  );
  // Named by the AI's merchant when it has one, else the parsed bank text — so a lender shows up before any AI run.
  for (const tx of nameTransactions(payments)) {
    const entry = paid.get(tx.displayMerchant) ?? { totalCents: 0, count: 0, lastDate: tx.date, reachesACard: false };
    entry.totalCents += -tx.amountCents;
    entry.count += 1;
    if (tx.date > entry.lastDate) entry.lastDate = tx.date;
    entry.reachesACard ||= landsOnACard(tx);
    paid.set(tx.displayMerchant, entry);
  }

  return [...paid]
    .filter(([merchant, entry]) => {
      // Connected when its money shows up on a connected card — the only sure sign for a store card paid
      // under its issuer's name ("SYNCHRONY BANK" for a store card, say) — or, failing that, when the
      // lender's leading word appears in a connected debt's name ("Northwind Bank" ↔ "Northwind Bank – Rewards Card…").
      if (entry.reachesACard) return false;
      const word = merchant.toLowerCase().split(/[^a-z0-9]+/).find((part) => part.length >= 3);
      return !word || !debtNames.some((name) => name.includes(word));
    })
    .map(([merchant, { reachesACard: _connected, ...entry }]) => ({ merchant, ...entry }))
    .sort((a, b) => b.totalCents - a.totalCents);
}
