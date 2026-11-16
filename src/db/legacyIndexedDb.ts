import Dexie, { type Table } from 'dexie';
import type { Account, AppSettings, LegacyDump, RecurringException, RecurringRule, Transaction } from '../types';

/**
 * Read-only access to the pre-Postgres browser database ("budget-calendar"
 * in IndexedDB), used once to move existing data to the server. Nothing
 * writes here any more; the old data is left in place as a backup.
 * This is the only file allowed to touch Dexie (arch-tested).
 */

const LEGACY_DB_NAME = 'budget-calendar';

class LegacyDB extends Dexie {
  accounts!: Table<Account, number>;
  transactions!: Table<Transaction, number>;
  recurringRules!: Table<RecurringRule, number>;
  recurringExceptions!: Table<RecurringException, number>;
  settings!: Table<{ key: string; value: unknown }, string>;

  constructor() {
    super(LEGACY_DB_NAME);
    this.version(1).stores({
      accounts: '++id, name',
      transactions: '++id, accountId, date, [accountId+importHash]',
      recurringRules: '++id, accountId',
      recurringExceptions: '++id, ruleId, [ruleId+originalDate]',
      settings: 'key',
    });
  }
}

/** The legacy data, or null when this browser never held any. */
export async function readLegacyDump(): Promise<LegacyDump | null> {
  // Opening a Dexie database creates it, so check first: don't litter
  // fresh browsers with an empty legacy database.
  if (!(await Dexie.exists(LEGACY_DB_NAME))) return null;
  const db = new LegacyDB();
  try {
    const [accounts, transactions, recurringRules, recurringExceptions, settingsRow] = await Promise.all([
      db.accounts.toArray(),
      db.transactions.toArray(),
      db.recurringRules.toArray(),
      db.recurringExceptions.toArray(),
      db.settings.get('app-settings'),
    ]);
    if (accounts.length === 0) return null;
    return {
      accounts,
      transactions,
      recurringRules,
      recurringExceptions,
      settings: settingsRow?.value as AppSettings | undefined,
    };
  } finally {
    db.close();
  }
}
