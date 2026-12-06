import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test } from 'vitest';
import { App } from '../../src/App';
import { SubscriptionsPage } from '../../src/components/subscriptions/SubscriptionsPage';
import { createAccount } from '../../src/db/accountRepo';
import { getSettings, saveSettings } from '../../src/db/settingsRepo';
import { bulkCreateTransactions } from '../../src/db/transactionRepo';
import { addDaysISO, todayISO } from '../../src/services/dateUtils';
import { db } from '../support/testDb';
import { goTo } from '../support/navigate';

let checking: number;
let savings: number;

/** Two video services billed 30 days apart (whatever today is); the first just got dearer. */
beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  const today = todayISO();
  checking = await createAccount({ name: 'Checking', startingBalanceCents: 200_000, startingBalanceDate: today, createdAt: '' });
  savings = await createAccount({ name: 'Savings', startingBalanceCents: 500_000, startingBalanceDate: today, createdAt: '' });
  const charge = (daysAgo: number, amountCents: number, description: string) => ({
    accountId: checking, date: addDaysISO(today, -daysAgo), description, amountCents, category: 'Subscriptions & Streaming', source: 'simplefin' as const, createdAt: '',
  });
  await bulkCreateTransactions([
    ...[150, 120, 90, 60, 30].map((daysAgo) => charge(daysAgo, -799, 'PEACOCK')),
    charge(0, -899, 'PEACOCK'),
    ...[140, 110, 80, 50, 20].map((daysAgo) => charge(daysAgo, -1_199, 'PARAMOUNT+')),
  ]);
});

describe('SubscriptionsPage', () => {
  test('what got dearer, what overlaps, and every subscription with its price history', async () => {
    render(<SubscriptionsPage filter="all" />);

    const rise = await screen.findByRole('region', { name: 'Price went up' });
    expect(within(rise).getByText(/Peacock: \$7\.99 → \$8\.99 a month \(13% more\)/)).toBeInTheDocument();
    expect(within(rise).getByText(/on Checking · about \$12\.00 more a year/)).toBeInTheDocument();

    const overlap = screen.getByRole('region', { name: 'Paying more than once?' });
    expect(within(overlap).getByText(/2 video streaming services/)).toBeInTheDocument();
    expect(within(overlap).getByText(/\$20\.98 a month together/)).toBeInTheDocument();

    const list = screen.getByRole('region', { name: 'Subscriptions' });
    expect(within(list).getAllByRole('row')).toHaveLength(3); // header + 2
    expect(within(list).getByText(/\$7\.99 → \$8\.99/)).toBeInTheDocument();
    expect(screen.getByText('$20.98')).toBeInTheDocument(); // per month, together
  });

  test('dismissing is remembered: gone from the tab, and kept in settings for the email too', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<SubscriptionsPage filter="all" />);
    await user.click(await screen.findByRole('button', { name: 'Dismiss the price rise for Peacock' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Price went up' })).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Dismiss: video streaming services' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Paying more than once?' })).not.toBeInTheDocument());

    const keys = (await getSettings()).dismissedSubscriptionFindings ?? [];
    expect(keys).toHaveLength(2);
    expect(keys.some((key) => key.startsWith('price|'))).toBe(true);
    unmount();
    render(<SubscriptionsPage filter="all" />);
    await screen.findByRole('region', { name: 'Subscriptions' });
    expect(screen.queryByRole('region', { name: 'Price went up' })).not.toBeInTheDocument();
  });

  test('“We cancelled it” takes it out of the totals and overlaps at once, lists it as cancelled, and Undo brings it back', async () => {
    const user = userEvent.setup();
    render(<SubscriptionsPage filter="all" />);
    await screen.findByText('$251.76'); // a year, both together
    await user.click(screen.getByRole('button', { name: 'We cancelled it: Paramount+' }));

    expect(await screen.findByText('$107.88')).toBeInTheDocument(); // Peacock alone
    expect(within(screen.getByRole('region', { name: 'Subscriptions' })).getAllByRole('row')).toHaveLength(2); // header + Peacock
    expect(screen.queryByRole('region', { name: 'Paying more than once?' })).not.toBeInTheDocument();
    const cancelled = screen.getByRole('group', { name: /Cancelled \(1\)/ });
    expect(within(cancelled).getByText(/Paramount\+ — \$11\.99 a month, cancelled/)).toBeInTheDocument();
    // Kept through the API, so the email knows too.
    const saved = (await getSettings()).cancelledSubscriptions ?? [];
    expect(saved).toEqual([{ key: expect.stringContaining('#'), on: todayISO() }]);

    await user.click(within(cancelled).getByRole('button', { name: 'Undo: Paramount+ is not cancelled' }));
    expect(await screen.findByText('$251.76')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /Cancelled/ })).not.toBeInTheDocument();
    expect((await getSettings()).cancelledSubscriptions).toEqual([]);

    // Both cancelled: nothing running — not "none found".
    await user.click(screen.getByRole('button', { name: 'We cancelled it: Paramount+' }));
    await user.click(await screen.findByRole('button', { name: 'We cancelled it: Peacock' }));
    expect(await screen.findByText('Nothing running right now.')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: /Cancelled \(2\)/ })).toBeInTheDocument();
  });

  test('a charge after cancelling is called out — signed up again, or that charge was expected', async () => {
    const user = userEvent.setup();
    const first = render(<SubscriptionsPage filter="all" />);
    await user.click(await screen.findByRole('button', { name: 'We cancelled it: Peacock' }));
    await waitFor(async () => expect((await getSettings()).cancelledSubscriptions).toHaveLength(1));
    first.unmount();
    // Said to be cancelled ten days ago — but Peacock charged today.
    const settings = await getSettings();
    const { key } = settings.cancelledSubscriptions![0]!;
    const tenDaysAgo = async () => saveSettings({ ...(await getSettings()), cancelledSubscriptions: [{ key, on: addDaysISO(todayISO(), -10) }] });
    await tenDaysAgo();

    const second = render(<SubscriptionsPage filter="all" />);
    const warning = await screen.findByRole('region', { name: 'Charged after you cancelled' });
    expect(within(warning).getByText(/Peacock: \$8\.99 on .+, after you cancelled it on .+/)).toBeInTheDocument();
    expect(screen.getByText('$251.76')).toBeInTheDocument(); // still billing, so still counted
    await user.click(within(warning).getByRole('button', { name: 'That was expected: Peacock' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Charged after you cancelled' })).not.toBeInTheDocument());
    expect((await getSettings()).cancelledSubscriptions).toEqual([{ key, on: todayISO() }]);
    expect(screen.getByText('$143.88')).toBeInTheDocument(); // Paramount+ alone
    second.unmount();

    await tenDaysAgo();
    render(<SubscriptionsPage filter="all" />);
    await user.click(within(await screen.findByRole('region', { name: 'Charged after you cancelled' })).getByRole('button', { name: 'We signed up again: Peacock' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Charged after you cancelled' })).not.toBeInTheDocument());
    expect((await getSettings()).cancelledSubscriptions).toEqual([]);
  });

  test('follows the account filter', async () => {
    render(<SubscriptionsPage filter={[savings]} />);
    expect(await screen.findByText(/No subscriptions found/)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Price went up' })).not.toBeInTheDocument();
  });

  test('is a tab in the header', async () => {
    const user = userEvent.setup();
    render(<App />);
    await goTo(user, 'Reports', 'Subscriptions');
    expect(await screen.findByRole('region', { name: 'Price went up' })).toBeInTheDocument();
  });
});
