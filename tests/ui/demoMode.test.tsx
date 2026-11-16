import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { App } from '../../src/App';
import { createAccount } from '../../src/db/accountRepo';
import { setDemoData } from '../../src/db/http';
import { bulkCreateTransactions } from '../../src/db/transactionRepo';
import { addDaysISO, todayISO } from '../../src/services/dateUtils';
import { getDemoBackend } from '../support/backend';
import { accountButton, fromMenu, goTo } from '../support/navigate';
import { db } from '../support/testDb';

const today = todayISO();
const DEMO_CHECKING = 'Harbor Credit Union – Everyday Checking (4821)';
/** The accounts the header's selector offers (opened, read, closed again). */
const accountNames = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(accountButton());
  const names = within(screen.getByRole('dialog', { name: 'Account filter' }))
    .getAllByRole('checkbox')
    .map((box) => box.closest('label')!.textContent);
  await user.keyboard('{Escape}');
  return names;
};

// Building the demo household takes a moment (a whole database); do it before the tests, not inside a one-second wait.
beforeAll(() => getDemoBackend(), 60_000);

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  window.history.replaceState(null, '', '/');
  const checking = await createAccount({ name: 'My Real Checking', startingBalanceCents: 523_417, startingBalanceDate: addDaysISO(today, -30), createdAt: '' });
  await bulkCreateTransactions(
    [0, 7, 14].map((back) => ({ accountId: checking, date: addDaysISO(today, -back), description: 'Corner Market', amountCents: -12_345, source: 'manual' as const, createdAt: '', category: 'Groceries' })),
  );
});

afterEach(() => {
  window.history.replaceState(null, '', '/');
  setDemoData(false);
});

describe('demo mode: a made-up household instead of your own', () => {
  test('switches the whole app to the demo data and back, never mixing the two', async () => {
    const user = userEvent.setup();
    render(<App />);
    expect((await screen.findAllByText('Corner Market')).length).toBeGreaterThan(0);

    await fromMenu(user, 'Demo mode');
    expect(await screen.findByText(/You're looking at a made-up household/)).toBeInTheDocument();
    // The demo opens on its own checking account (its remembered pick).
    await waitFor(() => expect(accountButton()).toHaveTextContent(DEMO_CHECKING));
    const demoAccounts = await accountNames(user);
    expect(demoAccounts).toContain(DEMO_CHECKING);
    expect(demoAccounts).not.toContain('My Real Checking');
    expect(screen.queryByText('Corner Market')).not.toBeInTheDocument();
    expect(new URLSearchParams(window.location.search).has('demo')).toBe(true);
    // Its numbers are made up, so they are shown — nothing is blurred.
    expect(document.documentElement).not.toHaveAttribute('data-demo');
    // There is no bank behind the demo.
    expect(screen.getByRole('button', { name: 'Sync bank' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Back to my data' }));
    expect((await screen.findAllByText('Corner Market')).length).toBeGreaterThan(0);
    await waitFor(() => expect(accountButton()).toHaveTextContent('All combined'));
    const ownAccounts = await accountNames(user);
    expect(ownAccounts).toContain('My Real Checking');
    expect(ownAccounts).not.toContain(DEMO_CHECKING);
    expect(window.location.search).toBe('');
    expect(screen.queryByText(/You're looking at a made-up household/)).not.toBeInTheDocument();
  });

  test('a ?demo link opens straight into the demo; its receipts come with their pictures', async () => {
    window.history.replaceState(null, '', '/?demo');
    const user = userEvent.setup();
    render(<App />);
    await waitFor(() => expect(accountButton()).toHaveTextContent(DEMO_CHECKING));
    expect(screen.queryByText('Corner Market')).not.toBeInTheDocument();

    await goTo(user, 'Reports', 'Receipts');
    await waitFor(() => expect(document.querySelectorAll('img').length).toBeGreaterThan(0));
    // A picture is loaded by the browser itself, so its address says which data it is from.
    for (const image of document.querySelectorAll('img')) expect(image.getAttribute('src')).toMatch(/^\/api\/receipts\/\d+\/image\?dataset=demo$/);
  });
});
