import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test } from 'vitest';
import { App } from '../../src/App';
import { db } from '../support/testDb';
import { createAccount, deleteAccount } from '../../src/db/accountRepo';
import { getSettings, saveSettings } from '../../src/db/settingsRepo';
import { accountButton, fromMenu, pickAccounts } from '../support/navigate';

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});

describe('App', () => {
  test('cold start opens on the first-run welcome (tested in welcome.test.tsx); after it, the calendar', async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Welcome' })).toBeInTheDocument();
    // Accounts come from the bank or a bank file — never typed in, never CSV.
    expect(screen.queryByRole('button', { name: /creating an account/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/CSV/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Skip setup' }));
    expect(screen.getByText('Budget Calendar')).toBeInTheDocument();
    // jsdom has no matchMedia sizing, so the agenda list renders.
    expect(await screen.findByLabelText('Month agenda')).toBeInTheDocument();
  });

  test('with an account present, the welcome disappears and the filter lists it', async () => {
    await createAccount({
      name: 'Chase Checking',
      startingBalanceCents: 100_000,
      startingBalanceDate: '2026-07-01',
      createdAt: new Date().toISOString(),
    });
    const user = userEvent.setup();
    render(<App />);
    await waitFor(() => expect(accountButton()).toHaveTextContent('All combined'));
    expect(screen.queryByRole('heading', { name: 'Welcome' })).not.toBeInTheDocument();
    expect(screen.queryByText(/No accounts yet/)).not.toBeInTheDocument();
    await user.click(accountButton());
    expect(await screen.findByRole('checkbox', { name: 'Chase Checking' })).toBeChecked();
  });

  test('Accounts → Add from bank opens Sync bank (the only way to add one)', async () => {
    await saveSettings({ lowBalanceThresholdCents: 10_000, setupDone: true });
    const user = userEvent.setup();
    render(<App />);
    await fromMenu(user, 'Accounts');
    await user.click(await screen.findByRole('button', { name: 'Add from bank' }));
    expect(await screen.findByRole('button', { name: 'Fetch from bank' })).toBeInTheDocument();
  });

  describe('account filter remembers the last pick', () => {
    const seed = (name: string) =>
      createAccount({ name, startingBalanceCents: 0, startingBalanceDate: '2026-07-01', createdAt: new Date().toISOString() });

    test('the picked account is the default the next time the app opens', async () => {
      const user = userEvent.setup();
      await seed('Checking');
      const savingsId = await seed('Savings');
      await saveSettings({ lowBalanceThresholdCents: 77_700 });

      const first = render(<App />);
      await waitFor(() => expect(accountButton()).toHaveTextContent('All combined'));
      await pickAccounts(user, { only: 'Savings' });
      expect(accountButton()).toHaveTextContent('Savings');
      // Stored server-side, without clobbering the other settings.
      await waitFor(async () =>
        expect(await getSettings()).toMatchObject({ defaultAccountFilter: [savingsId], lowBalanceThresholdCents: 77_700 }),
      );

      first.unmount();
      render(<App />);
      await waitFor(() => expect(accountButton()).toHaveTextContent('Savings'));
    });

    test('several accounts are remembered as they were picked; ticking every one is All combined', async () => {
      const user = userEvent.setup();
      const checking = await seed('Checking');
      await seed('Savings');
      const card = await seed('Northwind Card');
      await saveSettings({ lowBalanceThresholdCents: 10_000, setupDone: true });

      const first = render(<App />);
      await waitFor(() => expect(accountButton()).toHaveTextContent('All combined'));
      await pickAccounts(user, { toggle: ['Savings'] });
      expect(accountButton()).toHaveTextContent('Checking + Northwind Card');
      await waitFor(async () => expect((await getSettings()).defaultAccountFilter).toEqual([checking, card]));

      first.unmount();
      render(<App />);
      await waitFor(() => expect(accountButton()).toHaveTextContent('Checking + Northwind Card'));
      await pickAccounts(user, { toggle: ['Savings'] });
      expect(accountButton()).toHaveTextContent('All combined');
      await waitFor(async () => expect((await getSettings()).defaultAccountFilter).toBe('all'));
    });

    test('picking "All combined" is remembered too', async () => {
      const user = userEvent.setup();
      await seed('Checking');
      const id = await seed('Savings');
      await saveSettings({ lowBalanceThresholdCents: 10_000, defaultAccountFilter: [id] });

      const first = render(<App />);
      await waitFor(() => expect(accountButton()).toHaveTextContent('Savings'));
      await pickAccounts(user, 'All combined');
      await waitFor(async () => expect((await getSettings()).defaultAccountFilter).toBe('all'));

      first.unmount();
      render(<App />);
      await waitFor(() => expect(accountButton()).toHaveTextContent('All combined'));
    });

    test('an account deleted since drops out of the selection; none left is "All combined"', async () => {
      const kept = await seed('Checking');
      await seed('Savings');
      const goneId = await seed('Closed');
      await saveSettings({ lowBalanceThresholdCents: 10_000, defaultAccountFilter: [kept, goneId] });
      await deleteAccount(goneId);

      const first = render(<App />);
      await waitFor(() => expect(accountButton()).toHaveTextContent('Checking'));
      first.unmount();

      await deleteAccount(kept);
      render(<App />);
      await waitFor(() => expect(accountButton()).toHaveTextContent('All combined'));
    });
  });
});
