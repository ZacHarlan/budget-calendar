import type { Account, EnrichedTransaction, ISODate, NetWorthPoint } from '../types';
import { computeDailySummaries } from './balance';
import { addMonthsISO, monthEndISO } from './dateUtils';
import { kindOf } from './planForecast';

/**
 * Net worth over time: what the connected accounts held at the end of each
 * month, minus what the cards and loans owed — from the running-balance
 * engine, the same one the calendar and the debt burn-down read, so this
 * month's figure is today's balances.
 *
 * Only what the app can see: a house, a car or investments that aren't
 * connected here are not in it, and the page says so.
 *
 * An account's history starts in the month of its first transaction: before
 * that the app knows nothing about it, so those months are null for it — not
 * a guess, and not zero. A month is `complete` only when every account has a
 * figure; an account connected later would otherwise read as money appearing
 * (or debt jumping) that month. An account with no transactions at all
 * counts from this month, at its balance today.
 */

interface NetWorth {
  /** Every account, money first then debts, each by id. */
  accounts: { accountId: number; name: string; kind: 'deposit' | 'debt' }[];
  /** Oldest first; the last is this month, as of today. */
  points: NetWorthPoint[];
  /** The first month every account has a figure; undefined when there are no accounts. */
  completeFrom?: string;
}

export function buildNetWorth(input: { accounts: Account[]; transactions: EnrichedTransaction[]; today: ISODate }): NetWorth {
  const { transactions, today } = input;
  const thisMonth = today.slice(0, 7);
  const tracked = input.accounts
    .filter((account) => account.id !== undefined)
    .map((account) => ({ account, kind: kindOf(account) }))
    .sort((a, b) => Number(a.kind === 'debt') - Number(b.kind === 'debt') || a.account.id! - b.account.id!);
  const accounts = tracked.map(({ account, kind }) => ({ accountId: account.id!, name: account.name, kind }));
  if (tracked.length === 0) return { accounts, points: [] };

  // When each account's history begins.
  const firstMonth = new Map<number, string>(tracked.map(({ account }) => [account.id!, thisMonth]));
  for (const tx of transactions) {
    if (tx.date > today) continue;
    const known = firstMonth.get(tx.accountId);
    if (known !== undefined && tx.date.slice(0, 7) < known) firstMonth.set(tx.accountId, tx.date.slice(0, 7));
  }
  const first = `${[...firstMonth.values()].sort()[0]!}-01`;
  const balances = new Map(
    tracked.map(({ account }) => [account.id!, computeDailySummaries({ accounts: [account], transactions, occurrences: [], rangeStart: first, rangeEnd: today })]),
  );

  const points: NetWorthPoint[] = [];
  for (let month = first.slice(0, 7); month <= thisMonth; month = addMonthsISO(`${month}-01`, 1).slice(0, 7)) {
    const end = monthEndISO(`${month}-01`) < today ? monthEndISO(`${month}-01`) : today;
    const balanceCents: Record<number, number | null> = {};
    let ownedCents = 0;
    let owedCents = 0;
    for (const { account, kind } of tracked) {
      const known = firstMonth.get(account.id!)! <= month;
      const balance = known ? (balances.get(account.id!)!.get(end)?.endBalanceCents ?? 0) : null;
      balanceCents[account.id!] = balance;
      if (balance === null) continue;
      // A card holding a credit owes nothing (as on the debt burn-down); an overdrawn account holds less than nothing.
      if (kind === 'debt') owedCents += Math.max(0, -balance);
      else ownedCents += balance;
    }
    points.push({ month, ownedCents, owedCents, netCents: ownedCents - owedCents, balanceCents, complete: Object.values(balanceCents).every((cents) => cents !== null) });
  }
  const completeFrom = points.find((point) => point.complete)?.month;
  return { accounts, points, ...(completeFrom && { completeFrom }) };
}

/**
 * Where net worth and debt stood at the end of two months, when both count
 * every account — null otherwise, or when either month isn't there.
 */
export function netWorthChangeBetween(
  points: NetWorthPoint[],
  fromMonth: string,
  toMonth: string,
): { fromMonth: string; toMonth: string; netStartCents: number; netEndCents: number; owedStartCents: number; owedEndCents: number } | null {
  const from = points.find((point) => point.month === fromMonth);
  const to = points.find((point) => point.month === toMonth);
  if (!from || !to || !from.complete || !to.complete) return null;
  return { fromMonth, toMonth, netStartCents: from.netCents, netEndCents: to.netCents, owedStartCents: from.owedCents, owedEndCents: to.owedCents };
}

/**
 * How net worth moved between two months that both count every account —
 * null when the earlier one is missing or left an account out (a change
 * measured from a partial month would be made of accounts appearing).
 */
export function netWorthChange(points: NetWorthPoint[], fromMonth: string): { fromMonth: string; cents: number } | null {
  const last = points[points.length - 1];
  const from = points.find((point) => point.month === fromMonth);
  if (!last || !from || from === last || !from.complete || !last.complete) return null;
  return { fromMonth, cents: last.netCents - from.netCents };
}
