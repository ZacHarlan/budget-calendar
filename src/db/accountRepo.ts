import type { Account } from '../types';
import { rpc } from './http';
import { notifyDataChanged } from './changeBus';

export async function listAccounts(): Promise<Account[]> {
  return rpc('listAccounts');
}

export async function createAccount(account: Omit<Account, 'id'>): Promise<number> {
  const id = await rpc('createAccount', account);
  notifyDataChanged();
  return id;
}

export async function updateAccount(id: number, changes: Partial<Account>): Promise<void> {
  await rpc('updateAccount', id, changes);
  notifyDataChanged();
}

/** Deletes the account AND all of its transactions, rules, and exceptions. */
export async function deleteAccount(id: number): Promise<void> {
  await rpc('deleteAccount', id);
  notifyDataChanged();
}
