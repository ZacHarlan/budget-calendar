import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test } from 'vitest';
import { useMonthData } from '../../src/hooks/useMonthData';
import { createAccount } from '../../src/db/accountRepo';
import { createRule } from '../../src/db/recurringRepo';
import { getSettings, saveSettings } from '../../src/db/settingsRepo';
import { bulkCreateTransactions } from '../../src/db/transactionRepo';
import { addDaysISO, addMonthsISO, monthStartISO, todayISO } from '../../src/services/dateUtils';
import { nameTransactions, seriesKeyOf } from '../../src/services/merchantTotals';
import { db } from '../support/testDb';

const today = todayISO();
/** A due date a few days ahead whose day of the month exists in every month (≤ 28), so the fixture never depends on the date. */
const due = (() => {
  for (let ahead = 2; ; ahead += 1) {
    const date = addDaysISO(today, ahead);
    if (Number(date.slice(8)) <= 28) return date;
  }
})();

let checking: number;

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  checking = await createAccount({ name: 'Checking', startingBalanceCents: 300_000, startingBalanceDate: today, createdAt: '' });
  await createRule({ accountId: checking, description: 'Phone Co', amountCents: -8_000, frequency: { kind: 'monthlyDay', day: Number(due.slice(8)) }, startDate: addMonthsISO(due, -6), createdAt: '' });
  // Three months of the bill being paid on its day: the rule's payee is known from its history.
  await bulkCreateTransactions(
    [1, 2, 3].map((back) => ({ accountId: checking, date: addMonthsISO(due, -back), description: 'PHONE CO AUTOPAY', amountCents: -8_000, source: 'simplefin' as const, createdAt: '' })),
  );
});

const occurrencesOn = (days: ReturnType<typeof useMonthData>['days'], date: string) =>
  days.find((day) => day.date === date)!.entries.filter((entry) => entry.kind === 'occurrence');

describe('useMonthData', () => {
  test('a bill already paid early is not also projected on its due date', async () => {
    await bulkCreateTransactions([{ accountId: checking, date: today, description: 'PHONE CO AUTOPAY', amountCents: -8_000, source: 'simplefin', createdAt: '' }]);
    const { result } = renderHook(() => useMonthData(monthStartISO(due), 'all'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(occurrencesOn(result.current.days, due)).toEqual([]);
  });

  test('an unpaid one is projected', async () => {
    const { result } = renderHook(() => useMonthData(monthStartISO(due), 'all'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(occurrencesOn(result.current.days, due)).toHaveLength(1);
  });

  test('a subscription the user cancelled is not projected; signing up again brings it back', async () => {
    // The Subscriptions page keys a subscription by its payee series and first charge.
    const [named] = nameTransactions([{ id: 1, accountId: checking, date: addMonthsISO(due, -3), description: 'PHONE CO AUTOPAY', amountCents: -8_000, source: 'simplefin', createdAt: '' }]);
    const key = `${seriesKeyOf(named!)}#${addMonthsISO(due, -3)}`;
    await saveSettings({ ...(await getSettings()), cancelledSubscriptions: [{ key, on: today }] });
    const cancelled = renderHook(() => useMonthData(monthStartISO(due), 'all'));
    await waitFor(() => expect(cancelled.result.current.loading).toBe(false));
    await waitFor(() => expect(occurrencesOn(cancelled.result.current.days, due)).toEqual([]));

    await saveSettings({ ...(await getSettings()), cancelledSubscriptions: [] });
    const again = renderHook(() => useMonthData(monthStartISO(due), 'all'));
    await waitFor(() => expect(again.result.current.loading).toBe(false));
    await waitFor(() => expect(occurrencesOn(again.result.current.days, due)).toHaveLength(1));
  });

  test('the balance is cash (and warnings apply) only when no card or loan is in view', async () => {
    const card = await createAccount({ name: 'Card', startingBalanceCents: -50_000, startingBalanceDate: today, createdAt: '' });
    const all = renderHook(() => useMonthData(monthStartISO(today), 'all'));
    await waitFor(() => expect(all.result.current.loading).toBe(false));
    expect(all.result.current.cashView).toBe(false);

    const justChecking = renderHook(() => useMonthData(monthStartISO(today), [checking]));
    await waitFor(() => expect(justChecking.result.current.loading).toBe(false));
    expect(justChecking.result.current.cashView).toBe(true);

    const justCard = renderHook(() => useMonthData(monthStartISO(today), [card]));
    await waitFor(() => expect(justCard.result.current.loading).toBe(false));
    expect(justCard.result.current.cashView).toBe(false);
  });
});
