import type { Account, AccountFilter } from '../types';

/**
 * The header's account selection: "all" (All combined), or one or more
 * accounts. A selection is kept in one shape — ids ascending, each once — so
 * the same accounts always mean the same selection (a write-up is stored for
 * exactly the accounts it covers).
 */

/** Whether an account is in view. */
export const inFilter = (filter: AccountFilter, accountId: number): boolean => filter === 'all' || filter.includes(accountId);

/** The one account in view, when there is exactly one (new entries default to it). */
export const singleAccountOf = (filter: AccountFilter): number | undefined => (filter !== 'all' && filter.length === 1 ? filter[0] : undefined);

/**
 * A pick, in its one shape. Nothing picked, or every account picked, is All
 * combined — the same accounts, and new ones join it as they arrive.
 */
export function pickAccounts(ids: number[], accounts: Account[]): AccountFilter {
  const picked = [...new Set(ids)].filter((id) => accounts.some((account) => account.id === id)).sort((a, b) => a - b);
  return picked.length === 0 || picked.length === accounts.length ? 'all' : picked;
}

/**
 * A remembered selection against the accounts there are now: deleted ones
 * drop out, and when none is left it's All combined. (An account id saved
 * before several could be picked is a selection of one.)
 */
export function selectionStillThere(saved: AccountFilter | number | undefined, accounts: Account[]): AccountFilter {
  if (saved === undefined || saved === 'all') return 'all';
  const ids = typeof saved === 'number' ? [saved] : saved;
  const left = [...new Set(ids)].filter((id) => accounts.some((account) => account.id === id)).sort((a, b) => a - b);
  return left.length === 0 ? 'all' : left;
}

/** How the selection reads: "All combined", the account's name, or "Checking + Savings" / "3 accounts". */
export function filterLabel(filter: AccountFilter, accounts: Account[]): string {
  if (filter === 'all') return 'All combined';
  const names = filter.flatMap((id) => accounts.find((account) => account.id === id)?.name ?? []);
  if (names.length === 0) return filter.length === 1 ? 'This account' : `${filter.length} accounts`;
  if (names.length === 1) return names[0]!;
  return names.length === 2 ? `${names[0]} + ${names[1]}` : `${names.length} accounts`;
}
