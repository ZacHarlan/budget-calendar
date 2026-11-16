import type { Account, AccountKind, Transaction } from '../types';
import { computeDailySummaries } from './balance';
import { addDaysISO } from './dateUtils';

/**
 * What an account is, judged from its balance over time — never from one
 * day. Checking that is overdrawn for a bad week is still checking; a card
 * holding a small refund credit is still a card. Days at exactly zero say
 * nothing (a paid-off card, an empty new account).
 *
 * Returns null when the history does not say clearly (mixed signs, or all
 * zero): keep whatever the account is now.
 */

/** The history looked at, ending at the account's own latest data (not today's date). */
const WINDOW_DAYS = 90;
/** How one-sided the non-zero days must be to decide. */
const CLEAR_SHARE = 0.9;

export function inferAccountKind(account: Account, transactions: Transaction[]): AccountKind | null {
  const own = transactions.filter((tx) => tx.accountId === account.id);
  const end = own.reduce((latest, tx) => (tx.date > latest ? tx.date : latest), account.startingBalanceDate);
  const days = computeDailySummaries({ accounts: [account], transactions: own, occurrences: [], rangeStart: addDaysISO(end, -(WINDOW_DAYS - 1)), rangeEnd: end });
  let owed = 0;
  let held = 0;
  for (const day of days.values()) {
    if (day.endBalanceCents < 0) owed += 1;
    else if (day.endBalanceCents > 0) held += 1;
  }
  const decided = owed + held;
  if (decided === 0) return null;
  if (owed / decided >= CLEAR_SHARE) return 'debt';
  if (held / decided >= CLEAR_SHARE) return 'deposit';
  return null;
}
