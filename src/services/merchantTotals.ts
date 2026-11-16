import type { MerchantTotal, NamedTransaction, EnrichedTransaction } from '../types';
import { buildDescriptionContext, parseDescription } from './descriptionParser';

/**
 * Answers "who did this category's money actually go to?" — so Shopping
 * reads as Target $412, Walmart $286, … instead of 98 undifferentiated rows.
 *
 * Each transaction is named by the AI's clean merchant when it has learned
 * one; otherwise the bank text is parsed for display, so the breakdown still
 * reads sensibly before any AI run. Returns the named rows alongside the
 * totals so the list and the breakdown always agree on a name.
 *
 * Pure: no I/O, and the same rows always produce the same result.
 */
/**
 * One payee's money in one direction on one account — how recurring
 * payments are grouped, and how an expected payment finds its real ones.
 */
export const seriesKeyOf = (transaction: Pick<NamedTransaction, 'displayMerchant' | 'amountCents' | 'accountId'>): string =>
  `${transaction.displayMerchant}|${transaction.amountCents > 0 ? 'in' : 'out'}|${transaction.accountId}`;

/** Names rows once: rows already named are passed through untouched (naming parses every description). */
export function nameTransactions(transactions: EnrichedTransaction[]): NamedTransaction[] {
  return transactions.every((transaction) => 'displayMerchant' in transaction)
    ? (transactions as NamedTransaction[])
    : summarizeByMerchant(transactions).named;
}

export function summarizeByMerchant(transactions: EnrichedTransaction[]): {
  named: NamedTransaction[];
  merchants: MerchantTotal[];
} {
  const context = buildDescriptionContext(transactions.map((transaction) => transaction.description));
  const named = transactions.map((transaction) => ({
    ...transaction,
    displayMerchant:
      transaction.merchant?.trim() || parseDescription(transaction.description, context).title.trim() || '(no description)',
  }));

  const byMerchant = new Map<string, MerchantTotal>();
  for (const transaction of named) {
    const total = byMerchant.get(transaction.displayMerchant) ?? {
      merchant: transaction.displayMerchant,
      spentCents: 0,
      refundedCents: 0,
      netCents: 0,
      count: 0,
    };
    if (transaction.amountCents < 0) total.spentCents += -transaction.amountCents;
    else total.refundedCents += transaction.amountCents;
    total.netCents = total.spentCents - total.refundedCents;
    total.count += 1;
    byMerchant.set(total.merchant, total);
  }

  // Biggest first; ties alphabetical so the order never jitters between renders.
  const merchants = [...byMerchant.values()].sort((a, b) => b.netCents - a.netCents || a.merchant.localeCompare(b.merchant));
  return { named, merchants };
}
