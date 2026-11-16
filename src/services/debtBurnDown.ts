import type { Account, BurnDownPoint, EnrichedTransaction, ISODate, PayoffResult, PayoffStrategy } from '../types';
import { computeDailySummaries } from './balance';
import { addMonthsISO, monthEndISO } from './dateUtils';
import { debtsFrom, planPayoff } from './payoff';
import { kindOf } from './planForecast';

/**
 * The debt burn-down: what every debt account owed at the end of each month
 * so far, then — from next month — what the payoff plan says each will owe
 * for a given monthly budget and strategy. The two meet at today: the actual
 * line ends on today's balances, which are exactly what the plan starts from
 * (both come from the running-balance engine).
 *
 * A debt's history starts in the month of its first transaction: before that
 * the app knows nothing about it, so those months are null — not a guess,
 * and not zero. A month is `complete` only when every debt has a figure, so
 * a total that would leave a card out can be shown as what it is.
 */

interface BurnDown {
  /** Every debt account, in a fixed order (by id) so each keeps its colour. */
  series: { accountId: number; name: string }[];
  points: BurnDownPoint[];
  plan: PayoffResult;
  /** The first month every debt has a figure; undefined when there is no history. */
  completeFrom?: string;
}

export function buildBurnDown(input: {
  accounts: Account[];
  transactions: EnrichedTransaction[];
  today: ISODate;
  budgetCents: number;
  strategy: PayoffStrategy;
}): BurnDown {
  const { accounts, transactions, today, budgetCents, strategy } = input;
  const debtAccounts = accounts.filter((account) => account.id !== undefined && kindOf(account) === 'debt').sort((a, b) => a.id! - b.id!);
  const series = debtAccounts.map((account) => ({ accountId: account.id!, name: account.name }));

  // When each debt's history begins.
  const firstMonth = new Map<number, string>();
  for (const tx of transactions) {
    if (tx.date > today || !debtAccounts.some((account) => account.id === tx.accountId)) continue;
    const month = tx.date.slice(0, 7);
    const known = firstMonth.get(tx.accountId);
    if (!known || month < known) firstMonth.set(tx.accountId, month);
  }

  const actual: BurnDownPoint[] = [];
  const starts = [...firstMonth.values()].sort();
  if (starts.length > 0) {
    const first = `${starts[0]}-01`;
    const balances = new Map(
      debtAccounts.map((account) => [
        account.id!,
        computeDailySummaries({ accounts: [account], transactions, occurrences: [], rangeStart: first, rangeEnd: today }),
      ]),
    );
    for (let month = first.slice(0, 7); month <= today.slice(0, 7); month = addMonthsISO(`${month}-01`, 1).slice(0, 7)) {
      const end = monthEndISO(`${month}-01`) < today ? monthEndISO(`${month}-01`) : today;
      const owedCents: Record<number, number | null> = {};
      for (const account of debtAccounts) {
        const since = firstMonth.get(account.id!);
        // A card holding a credit owes nothing; it is not a negative debt.
        owedCents[account.id!] = since && since <= month ? Math.max(0, -(balances.get(account.id!)!.get(end)?.endBalanceCents ?? 0)) : null;
      }
      const values = Object.values(owedCents);
      actual.push({
        month,
        kind: 'actual',
        owedCents,
        totalCents: values.reduce<number>((sum, cents) => sum + (cents ?? 0), 0),
        complete: values.every((cents) => cents !== null),
      });
    }
  }

  const plan = planPayoff(debtsFrom(accounts, transactions, today), budgetCents, strategy, today);
  const planned: BurnDownPoint[] = plan.schedule.map(({ month, owedCents }) => {
    // A debt not in the plan owes nothing now, and the plan adds nothing to it.
    const owed = Object.fromEntries(series.map(({ accountId }) => [accountId, owedCents[accountId] ?? 0]));
    return { month, kind: 'plan', owedCents: owed, totalCents: Object.values(owed).reduce((sum, cents) => sum + cents, 0), complete: true };
  });

  return {
    series,
    points: [...actual, ...planned],
    plan,
    ...(actual.some((point) => point.complete) && { completeFrom: actual.find((point) => point.complete)!.month }),
  };
}

/** The company owed, from the bank's account name ("Northwind Bank – Visa (1234)" → "Northwind Bank"). */
export const lenderOf = (accountName: string): string => accountName.split(' – ')[0]!.trim() || accountName;

/** The account part of the name ("Northwind Bank – Visa (1234)" → "Visa (1234)"); the whole name when there is none. */
const accountPartOf = (accountName: string): string => accountName.split(' – ').slice(1).join(' – ').trim() || accountName;

/**
 * For the stacked view: one band per account, the accounts of a lender kept
 * together (so a lender reads as a block, and what it is made of — the car
 * loan, the card, the credit line — is still visible). Lenders keep the
 * order of their first account; each band is named without the lender.
 */
export function byLender(series: { accountId: number; name: string }[]): {
  series: { accountId: number; name: string }[];
  groups: { name: string; accountIds: number[] }[];
} {
  const groups: { name: string; accountIds: number[] }[] = [];
  for (const { accountId, name } of series) {
    const lender = lenderOf(name);
    const known = groups.find((group) => group.name === lender);
    if (known) known.accountIds.push(accountId);
    else groups.push({ name: lender, accountIds: [accountId] });
  }
  const named = new Map(series.map(({ accountId, name }) => [accountId, accountPartOf(name)]));
  return { series: groups.flatMap((group) => group.accountIds.map((accountId) => ({ accountId, name: named.get(accountId)! }))), groups };
}
