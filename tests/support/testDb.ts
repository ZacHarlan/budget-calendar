import type { Transaction } from '../../src/types';
import { getTestBackend, resetTestBackend } from './backend';

/**
 * Direct reads of the test database for assertions, shaped like the old
 * Dexie handle so tests read naturally: `await db.accounts.count()`.
 */

function table<T extends { id?: number }>(load: () => Promise<T[]>) {
  const byId = async () => (await load()).sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  return {
    toArray: byId,
    count: async () => (await load()).length,
    get: async (id: number) => (await load()).find((row) => row.id === id),
  };
}

const repos = async () => (await getTestBackend()).repos;
const allTransactions = async (): Promise<Transaction[]> => (await repos()).listTransactionsThrough('9999-12-31');

export const db = {
  /** `await Promise.all(db.tables.map((t) => t.clear()))` wipes everything. */
  tables: [{ clear: resetTestBackend }],
  accounts: table(async () => (await repos()).listAccounts()),
  transactions: {
    ...table(allTransactions),
    orderBy: (_field: 'date') => ({
      // listTransactionsThrough already returns (date, id) order.
      toArray: allTransactions,
    }),
  },
  recurringRules: table(async () => (await repos()).listRules()),
  recurringExceptions: table(async () => (await repos()).listExceptions()),
};
