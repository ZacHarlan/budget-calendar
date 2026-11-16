import type { EnrichedTransaction, ISODate, Receipt } from '../types';
import { isInternalCategory } from './categories';
import { dayIndex } from './dateUtils';

/**
 * Receipts, once read: which bank transaction each one is, and what the
 * receipts say was bought. Pure — the server matches with it, the Receipts
 * page and the chat summarize with it.
 */

/** At most this many pictures in one upload (Receipts › Add receipts): each new one is one AI read. */
export const MAX_UPLOAD_PICTURES = 20;
/** The largest picture an upload accepts — after the page has shrunk it to a JPEG, far more than a receipt needs. */
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

/** A card charge posts a few days after the purchase (a pre-authorisation can show a day or two before). */
const POSTS_BEFORE_DAYS = 2;
const POSTS_AFTER_DAYS = 7;
/** A restaurant charge can be the receipt's total plus a tip written in afterwards. */
const MAX_TIP_SHARE = 0.35;

const words = (text: string) => new Set(text.toLowerCase().split(/[^a-z]+/).filter((word) => word.length >= 3));
const sharesAWord = (a: string, b: string) => {
  const wanted = words(a);
  return [...words(b)].some((word) => wanted.has(word));
};

/**
 * The bank transaction a receipt is: spending on or a few days after the
 * receipt's date, of exactly its total — or, when the store's name matches
 * too, its total plus a tip. Ambiguity is not guessed: two equally good
 * candidates means no match. `taken` holds transactions another receipt has.
 */
export function matchReceipt(
  receipt: Pick<Receipt, 'date' | 'totalCents' | 'merchant'>,
  transactions: EnrichedTransaction[],
  taken: ReadonlySet<number>,
): number | null {
  const { date, totalCents, merchant = '' } = receipt;
  if (!date || !totalCents || totalCents <= 0) return null;
  const day = dayIndex(date);
  const nearby = transactions.filter(
    (tx) =>
      tx.id !== undefined &&
      !taken.has(tx.id) &&
      tx.amountCents < 0 &&
      !isInternalCategory(tx.effectiveCategory) &&
      dayIndex(tx.date) - day >= -POSTS_BEFORE_DAYS &&
      dayIndex(tx.date) - day <= POSTS_AFTER_DAYS,
  );
  const named = (tx: EnrichedTransaction) => sharesAWord(merchant, `${tx.merchant ?? ''} ${tx.description}`);
  const rank = (tx: EnrichedTransaction) => (named(tx) ? 0 : 1) * 100 + Math.abs(dayIndex(tx.date) - day);

  const best = (candidates: EnrichedTransaction[]) => {
    if (candidates.length === 0) return null;
    const sorted = [...candidates].sort((a, b) => rank(a) - rank(b));
    if (sorted.length > 1 && rank(sorted[0]!) === rank(sorted[1]!)) return null;
    return sorted[0]!.id!;
  };
  const exact = nearby.filter((tx) => -tx.amountCents === totalCents);
  if (exact.length > 0) return best(exact);
  return best(nearby.filter((tx) => -tx.amountCents > totalCents && -tx.amountCents <= totalCents * (1 + MAX_TIP_SHARE) && named(tx)));
}

export interface ReceiptSpending {
  receiptCount: number;
  /** What the receipts' items add up to. */
  totalCents: number;
  /** By the items' own categories, biggest first. */
  byCategory: { category: string; cents: number; items: number }[];
  /** The things bought most (by money), across receipts. */
  topItems: { description: string; cents: number; count: number }[];
}

/** What the receipts dated within [from, to] say was bought. */
export function receiptSpending(receipts: Receipt[], from: ISODate, to: ISODate): ReceiptSpending {
  const inPeriod = receipts.filter((receipt) => receipt.status === 'read' && receipt.date && receipt.date >= from && receipt.date <= to);
  const byCategory = new Map<string, { cents: number; items: number }>();
  const byItem = new Map<string, { description: string; cents: number; count: number }>();
  let totalCents = 0;
  for (const receipt of inPeriod) {
    for (const item of receipt.items) {
      totalCents += item.amountCents;
      const category = byCategory.get(item.category) ?? { cents: 0, items: 0 };
      category.cents += item.amountCents;
      category.items += 1;
      byCategory.set(item.category, category);
      const key = item.description.trim().toLowerCase();
      const entry = byItem.get(key) ?? { description: item.description.trim(), cents: 0, count: 0 };
      entry.cents += item.amountCents;
      entry.count += 1;
      byItem.set(key, entry);
    }
  }
  return {
    receiptCount: inPeriod.length,
    totalCents,
    byCategory: [...byCategory].map(([category, totals]) => ({ category, ...totals })).sort((a, b) => b.cents - a.cents),
    topItems: [...byItem.values()].sort((a, b) => b.cents - a.cents || b.count - a.count).slice(0, 15),
  };
}
