import { describe, expect, test } from 'vitest';
import type { Account, Transaction } from '../../types';
import { inferAccountKind } from '../accountKind';
import { addDaysISO } from '../dateUtils';

const ANCHOR = '2026-09-20';
const account = (balance: number): Account => ({ id: 1, name: 'A', startingBalanceCents: balance, startingBalanceDate: ANCHOR, createdAt: '' });
const tx = (daysBefore: number, cents: number): Transaction => ({
  id: daysBefore, accountId: 1, date: addDaysISO(ANCHOR, -daysBefore), description: 'X', amountCents: cents, source: 'simplefin', createdAt: '',
});

describe('inferAccountKind', () => {
  test('a balance owed all along is a debt; money held all along is a deposit', () => {
    expect(inferAccountKind(account(-80_000), [])).toBe('debt');
    expect(inferAccountKind(account(120_000), [])).toBe('deposit');
  });

  test('checking overdrawn for a bad week is still checking', () => {
    // −$50 today after five $250 withdrawals; $1,200 before them.
    expect(inferAccountKind(account(-5_000), [1, 2, 3, 4, 5].map((d) => tx(d, -25_000)))).toBe('deposit');
  });

  test('a card holding a small credit after a big payment is still a card', () => {
    expect(inferAccountKind(account(2_000), [tx(2, 82_000)])).toBe('debt');
  });

  test('zero says nothing, and a mixed history does not decide', () => {
    expect(inferAccountKind(account(0), [])).toBeNull();
    // Half the window each way.
    expect(inferAccountKind(account(-10_000), [tx(45, -20_000)])).toBeNull();
  });

  test('the window ends at the account’s own latest data, so the answer never depends on the day it is asked', () => {
    const later: Transaction = { ...tx(0, -1_000), date: addDaysISO(ANCHOR, 200) };
    expect(inferAccountKind(account(120_000), [later])).toBe('deposit');
  });
});
