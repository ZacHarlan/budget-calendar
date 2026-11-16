import { useMemo } from 'react';
import type { Account, Occurrence, RecurringException, RecurringRule, Transaction } from '../types';
import {
  createRule,
  createTransaction,
  deleteAccount,
  deleteRule,
  deleteTransaction,
  putException,
  updateAccount,
  updateRule,
  updateTransaction,
} from '../services/dataService';

/**
 * Write operations, surfaced to components as a stable object. Components
 * never import services directly; every mutation flows through here.
 */
interface Mutations {
  editAccount: (id: number, changes: Partial<Account>) => Promise<void>;
  /** Deletes the account AND all of its transactions, rules, and exceptions. */
  removeAccount: (id: number) => Promise<void>;
  addTransaction: (tx: Omit<Transaction, 'id' | 'createdAt' | 'source'>) => Promise<number>;
  editTransaction: (id: number, changes: Partial<Transaction>) => Promise<void>;
  removeTransaction: (id: number) => Promise<void>;
  addRule: (rule: Omit<RecurringRule, 'id' | 'createdAt'>) => Promise<number>;
  editRule: (id: number, changes: Partial<RecurringRule>) => Promise<void>;
  removeRule: (id: number) => Promise<void>;
  /** "This occurrence only" edit — stores an override exception. */
  overrideOccurrence: (
    occurrence: Occurrence,
    override: NonNullable<RecurringException['override']>,
  ) => Promise<void>;
  /** "This occurrence only" delete — stores a skip exception. */
  skipOccurrence: (occurrence: Occurrence) => Promise<void>;
}

export function useMutations(): Mutations {
  return useMemo(
    () => ({
      editAccount: (id, changes) => updateAccount(id, changes),
      removeAccount: (id) => deleteAccount(id),
      addTransaction: (tx) =>
        createTransaction({ ...tx, source: 'manual', createdAt: new Date().toISOString() }),
      editTransaction: (id, changes) => updateTransaction(id, changes),
      removeTransaction: (id) => deleteTransaction(id),
      addRule: (rule) => createRule({ ...rule, createdAt: new Date().toISOString() }),
      editRule: (id, changes) => updateRule(id, changes),
      removeRule: (id) => deleteRule(id),
      overrideOccurrence: (occurrence, override) =>
        putException({
          ruleId: occurrence.ruleId,
          originalDate: occurrence.originalDate,
          kind: 'override',
          override,
        }),
      skipOccurrence: (occurrence) =>
        putException({
          ruleId: occurrence.ruleId,
          originalDate: occurrence.originalDate,
          kind: 'skip',
        }),
    }),
    [],
  );
}
