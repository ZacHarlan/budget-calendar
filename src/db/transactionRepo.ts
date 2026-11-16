import type { ISODate, Transaction, EnrichedTransaction, TransactionSearchResult } from '../types';
import { rpc } from './http';
import { notifyDataChanged } from './changeBus';

/** All transactions dated on or before `through`, optionally for some accounts only, with the AI's names and categories. */
export async function listTransactionsThrough(
  through: ISODate,
  accountIds?: number[],
): Promise<EnrichedTransaction[]> {
  return rpc('listTransactionsThrough', through, accountIds);
}

export async function createTransaction(tx: Omit<Transaction, 'id'>): Promise<number> {
  const id = await rpc('createTransaction', tx);
  notifyDataChanged();
  return id;
}

export async function updateTransaction(id: number, changes: Partial<Transaction>): Promise<void> {
  await rpc('updateTransaction', id, changes);
  notifyDataChanged();
}

export async function deleteTransaction(id: number): Promise<void> {
  await rpc('deleteTransaction', id);
  notifyDataChanged();
}

/** Bulk insert: one database transaction, one change event. */
export async function bulkCreateTransactions(txs: Omit<Transaction, 'id'>[]): Promise<void> {
  if (txs.length === 0) return;
  await rpc('bulkCreateTransactions', txs);
  notifyDataChanged();
}

/** Distinct categories across all transactions, for autocomplete. */
export async function listCategories(): Promise<string[]> {
  return rpc('listCategories');
}

/** Finds transactions across all history (description, category, merchant, or exact amount). */
export async function searchTransactions(query: string, accountIds?: number[]): Promise<TransactionSearchResult> {
  return rpc('searchTransactions', query, accountIds);
}

/** The transactions behind one report category in a period, newest first. */
export async function listTransactionsByCategory(periodStart: ISODate, periodEnd: ISODate, category: string, accountIds?: number[]): Promise<EnrichedTransaction[]> {
  return rpc('listTransactionsByCategory', periodStart, periodEnd, category, accountIds ?? null);
}
