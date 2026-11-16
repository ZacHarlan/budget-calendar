import { describe, expect, test } from 'vitest';
import type { Account } from '../../types';
import { filterLabel, inFilter, pickAccounts, selectionStillThere, singleAccountOf } from '../accountFilter';

const accounts: Account[] = ['Checking', 'Savings', 'Northwind Card'].map((name, index) => ({ id: index + 1, name, startingBalanceCents: 0, startingBalanceDate: '2026-01-01', createdAt: '' }));

describe('the header’s account selection', () => {
  test('a pick has one shape: ids ascending, each once; nothing or everything picked is All combined', () => {
    expect(pickAccounts([3, 1, 3], accounts)).toEqual([1, 3]);
    expect(pickAccounts([2], accounts)).toEqual([2]);
    expect(pickAccounts([], accounts)).toBe('all');
    expect(pickAccounts([1, 2, 3], accounts)).toBe('all');
    // An id that isn't an account is no pick at all.
    expect(pickAccounts([9], accounts)).toBe('all');
  });

  test('a remembered selection loses deleted accounts; an old single id is a selection of one', () => {
    expect(selectionStillThere([1, 9], accounts)).toEqual([1]);
    expect(selectionStillThere([9], accounts)).toBe('all');
    expect(selectionStillThere(2, accounts)).toEqual([2]);
    expect(selectionStillThere(undefined, accounts)).toBe('all');
    expect(selectionStillThere('all', accounts)).toBe('all');
  });

  test('how it reads, and which accounts are in view', () => {
    expect(filterLabel('all', accounts)).toBe('All combined');
    expect(filterLabel([2], accounts)).toBe('Savings');
    expect(filterLabel([1, 2], accounts)).toBe('Checking + Savings');
    expect(filterLabel([1, 2, 3], accounts)).toBe('3 accounts');
    expect(inFilter([1, 3], 3)).toBe(true);
    expect(inFilter([1, 3], 2)).toBe(false);
    expect(inFilter('all', 2)).toBe(true);
    expect(singleAccountOf([2])).toBe(2);
    expect(singleAccountOf([1, 2])).toBeUndefined();
    expect(singleAccountOf('all')).toBeUndefined();
  });
});
