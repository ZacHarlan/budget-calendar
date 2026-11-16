import type { Account, DaySummary, ISODate, Occurrence, Transaction } from '../types';
import { eachDayISO } from './dateUtils';

/**
 * Running-balance computation.
 *
 * For one account, the balance at end of day D is defined relative to the
 * account's starting balance at its as-of date A:
 *
 *   balance(D) = starting + f(D) − f(A)
 *
 * where f(X) = sum of all events (transactions + projected occurrences)
 * dated ≤ X. This single formula handles both directions: for D ≥ A it adds
 * events after the as-of date; for D < A it back-computes by removing events
 * between D and A. Events on or before the as-of date are treated as already
 * reflected in the starting balance.
 */

interface BalanceEvent {
  date: ISODate;
  accountId: number;
  amountCents: number;
}

interface BalanceInput {
  /** The accounts in the active filter. */
  accounts: Account[];
  /** All transactions for those accounts dated ≤ rangeEnd. */
  transactions: Transaction[];
  /** Projected occurrences for those accounts dated ≤ rangeEnd. */
  occurrences: Occurrence[];
  rangeStart: ISODate;
  rangeEnd: ISODate;
}

export function computeDailySummaries(input: BalanceInput): Map<ISODate, DaySummary> {
  const { accounts, transactions, occurrences, rangeStart, rangeEnd } = input;
  const accountIds = new Set(accounts.map((a) => a.id).filter((id): id is number => id !== undefined));

  const events: BalanceEvent[] = [];
  for (const tx of transactions) {
    if (accountIds.has(tx.accountId)) {
      events.push({ date: tx.date, accountId: tx.accountId, amountCents: tx.amountCents });
    }
  }
  for (const occ of occurrences) {
    if (accountIds.has(occ.accountId)) {
      events.push({ date: occ.date, accountId: occ.accountId, amountCents: occ.amountCents });
    }
  }
  events.sort((a, b) => a.date.localeCompare(b.date));

  // baseline = Σ starting_a − Σ f_a(asOf_a); then balance(D) = baseline + f(D).
  let baseline = 0;
  for (const account of accounts) {
    baseline += account.startingBalanceCents;
    for (const event of events) {
      if (event.accountId === account.id && event.date <= account.startingBalanceDate) {
        baseline -= event.amountCents;
      }
    }
  }

  const summaries = new Map<ISODate, DaySummary>();
  let cumulative = 0;
  let index = 0;

  // Advance through events dated before the visible range.
  while (index < events.length) {
    const event = events[index];
    if (!event || event.date >= rangeStart) break;
    cumulative += event.amountCents;
    index += 1;
  }

  for (const day of eachDayISO(rangeStart, rangeEnd)) {
    const startBalanceCents = baseline + cumulative;
    let netCents = 0;
    while (index < events.length) {
      const event = events[index];
      if (!event || event.date !== day) break;
      netCents += event.amountCents;
      cumulative += event.amountCents;
      index += 1;
    }
    summaries.set(day, { date: day, netCents, startBalanceCents, endBalanceCents: baseline + cumulative });
  }

  return summaries;
}
