import { render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test } from 'vitest';
import { App } from '../../src/App';
import { createAccount } from '../../src/db/accountRepo';
import { saveSettings } from '../../src/db/settingsRepo';
import { bulkCreateTransactions } from '../../src/db/transactionRepo';
import { useMonthData } from '../../src/hooks/useMonthData';
import { addDaysISO, monthStartISO, todayISO } from '../../src/services/dateUtils';
import { accountButton, goTo, pickAccounts } from '../support/navigate';
import { db } from '../support/testDb';

const today = todayISO();
// The starting balance is the balance at the end of its day: today's charges come after it.
const yesterday = addDaysISO(today, -1);
let checking: number;
let savings: number;
let card: number;

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await saveSettings({ lowBalanceThresholdCents: 10_000, setupDone: true });
  checking = await createAccount({ name: 'Checking', startingBalanceCents: 300_000, startingBalanceDate: yesterday, createdAt: '' });
  savings = await createAccount({ name: 'Savings', startingBalanceCents: 120_000, startingBalanceDate: yesterday, createdAt: '' });
  card = await createAccount({ name: 'Northwind Card', kind: 'debt', startingBalanceCents: -50_000, startingBalanceDate: yesterday, createdAt: '' });
  await bulkCreateTransactions(
    [
      [checking, -1_000],
      [savings, -2_000],
      [card, -4_000],
    ].map(([accountId, amountCents]) => ({ accountId: accountId!, date: today, description: 'CORNER MARKET', amountCents: amountCents!, source: 'simplefin' as const, createdAt: '' })),
  );
});

describe('several accounts at once', () => {
  test('the calendar balance is the picked accounts’ together; warnings apply while they all hold money', async () => {
    const endOfToday = (filter: Parameters<typeof useMonthData>[1]) => {
      const { result } = renderHook(() => useMonthData(monthStartISO(today), filter));
      return waitFor(() => {
        expect(result.current.loading).toBe(false);
        return { balance: result.current.days.find((day) => day.date === today)!.endBalanceCents, cashView: result.current.cashView };
      });
    };
    expect(await endOfToday([checking, savings])).toEqual({ balance: 300_000 + 120_000 - 1_000 - 2_000, cashView: true });
    expect(await endOfToday([checking, card])).toEqual({ balance: 300_000 - 50_000 - 1_000 - 4_000, cashView: false });
    expect((await endOfToday('all')).balance).toBe(300_000 + 120_000 - 50_000 - 7_000);
  });

  test('picked in the header: search and the spending report cover only those accounts', async () => {
    const user = userEvent.setup();
    render(<App />);
    await waitFor(() => expect(accountButton()).toHaveTextContent('All combined'));
    await pickAccounts(user, { toggle: ['Northwind Card'] });
    expect(accountButton()).toHaveTextContent('Checking + Savings');
    await user.keyboard('{Escape}');

    await user.type(screen.getByRole('searchbox', { name: 'Search transactions' }), 'corner');
    const results = await screen.findByRole('region', { name: 'Search results' });
    expect(await within(results).findByText(/matches/)).toHaveTextContent('2 matches · −$30.00 total');

    await goTo(user, 'Reports', 'Spending');
    expect(await screen.findByRole('heading', { name: 'Spending report — Checking + Savings' })).toBeInTheDocument();
  });
});
