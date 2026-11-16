import type { RecurringException, RecurringRule } from '../types';
import { rpc } from './http';
import { notifyDataChanged } from './changeBus';

export async function listRules(accountIds?: number[]): Promise<RecurringRule[]> {
  return rpc('listRules', accountIds);
}

export async function createRule(rule: Omit<RecurringRule, 'id'>): Promise<number> {
  const id = await rpc('createRule', rule);
  notifyDataChanged();
  return id;
}

/** Saves several rules at once: one request, one refresh. */
export async function createRules(rules: Omit<RecurringRule, 'id'>[]): Promise<number[]> {
  const ids = await rpc('createRules', rules);
  notifyDataChanged();
  return ids;
}

export async function updateRule(id: number, changes: Partial<RecurringRule>): Promise<void> {
  await rpc('updateRule', id, changes);
  notifyDataChanged();
}

/** Deletes a rule and all of its exceptions ("delete entire series"). */
export async function deleteRule(id: number): Promise<void> {
  await rpc('deleteRule', id);
  notifyDataChanged();
}

export async function listExceptions(): Promise<RecurringException[]> {
  return rpc('listExceptions');
}

/** Upserts the exception for (ruleId, originalDate) — one exception per occurrence. */
export async function putException(exception: Omit<RecurringException, 'id'>): Promise<void> {
  await rpc('putException', exception);
  notifyDataChanged();
}
