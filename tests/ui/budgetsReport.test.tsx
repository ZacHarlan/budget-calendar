import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ReportsPage } from '../../src/components/reports/ReportsPage';
import { createAccount } from '../../src/db/accountRepo';
import { getSettings } from '../../src/db/settingsRepo';
import { bulkCreateTransactions } from '../../src/db/transactionRepo';
import { addDaysISO, formatMonthYear, monthStartISO, todayISO } from '../../src/services/dateUtils';
import { db } from '../support/testDb';

// Dated today (always this month, whatever today is) and the last day of last month.
beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  const today = todayISO();
  const accountId = await createAccount({ name: 'Checking', startingBalanceCents: 100_000, startingBalanceDate: today, createdAt: '' });
  const tx = (date: string, amountCents: number, description: string, category: string) => ({ accountId, date, description, amountCents, category, source: 'manual' as const, createdAt: '' });
  await bulkCreateTransactions([
    tx(today, -1_200, 'Corner Deli', 'Dining & Takeout'),
    tx(today, -850, 'Bagel Barn', 'Dining & Takeout'),
    tx(today, -6_000, 'Family dinner out', 'Dining & Takeout'),
    tx(today, -4_000, 'Corner Grocer', 'Groceries'),
    tx(addDaysISO(monthStartISO(today), -1), -1_800, 'Corner Deli', 'Dining & Takeout'),
  ]);
});

const thisMonth = formatMonthYear(todayISO()).split(' ')[0]!;

describe('Reports → Budgets', () => {
  test('make a budget, see the month against it, edit it, email it, delete it', async () => {
    const user = userEvent.setup();
    render(<ReportsPage report="budgets" onJumpToDate={vi.fn()} />);
    expect(await screen.findByText('No budgets yet.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'New budget' }));
    const form = screen.getByRole('form', { name: 'New budget' });
    await user.type(within(form).getByRole('textbox', { name: 'Name' }), 'Lunches');
    await user.type(within(form).getByRole('textbox', { name: 'Monthly limit ($)' }), '100');
    await user.click(within(form).getByRole('checkbox', { name: 'Dining & Takeout' }));
    await user.type(within(form).getByRole('textbox', { name: 'Most one purchase can be ($, optional)' }), '25');
    await user.click(within(form).getByRole('checkbox', { name: /Email this budget/ }));
    await user.click(within(form).getByRole('button', { name: 'Save budget' }));

    const card = await screen.findByRole('region', { name: 'Lunches' });
    expect(within(card).getByText('$20.50')).toBeInTheDocument();
    expect(within(card).getByText(new RegExp(`of \\$100\\.00 spent in ${thisMonth}`))).toBeInTheDocument();
    expect(within(card).getByText(/^\$79\.50 left/)).toBeInTheDocument();
    // The family dinner is over the most one purchase can be; groceries are another category.
    expect(within(within(card).getByRole('region', { name: "This month's purchases" })).getAllByRole('listitem')).toHaveLength(2);
    const past = within(card).getByRole('region', { name: 'Past months' });
    expect(within(past).getAllByRole('row')).toHaveLength(5);
    expect(within(past).getByText('$18.00')).toBeInTheDocument();
    expect(within(card).getByText(/Email on — to the connected Gmail address/)).toBeInTheDocument();

    const [saved] = (await getSettings()).budgets ?? [];
    expect(saved).toMatchObject({
      name: 'Lunches',
      monthlyLimitCents: 10_000,
      rule: { categories: ['Dining & Takeout'], maxPerPurchaseCents: 2_500 },
      email: { enabled: true },
      // When it was made: a month before that isn't "kept" (Cal's celebrations).
      createdAt: todayISO(),
    });

    await user.click(within(card).getByRole('button', { name: 'Edit' }));
    const edit = screen.getByRole('form', { name: 'Edit budget' });
    await user.clear(within(edit).getByRole('textbox', { name: 'Monthly limit ($)' }));
    await user.type(within(edit).getByRole('textbox', { name: 'Monthly limit ($)' }), '15');
    await user.click(within(edit).getByRole('button', { name: 'Save budget' }));
    expect(await screen.findByText(/^Over by \$5\.50/)).toBeInTheDocument();
    // Editing keeps the day it was made.
    expect((await getSettings()).budgets).toEqual([expect.objectContaining({ id: saved!.id, monthlyLimitCents: 1_500, createdAt: todayISO() })]);

    // Gmail isn't connected here: the button says so instead of failing silently.
    await user.click(screen.getByRole('button', { name: 'Send email now' }));
    expect(await screen.findByText(/Gmail is not connected/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete budget' }));
    expect(await screen.findByText('No budgets yet.')).toBeInTheDocument();
    await waitFor(async () => expect((await getSettings()).budgets).toEqual([]));
  });

  test('a budget needs a name, a limit and something to count', async () => {
    const user = userEvent.setup();
    render(<ReportsPage report="budgets" onJumpToDate={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: 'New budget' }));
    const form = screen.getByRole('form', { name: 'New budget' });
    await user.type(within(form).getByRole('textbox', { name: 'Name' }), 'Lunches');
    await user.type(within(form).getByRole('textbox', { name: 'Monthly limit ($)' }), '100');
    await user.click(within(form).getByRole('button', { name: 'Save budget' }));
    expect(within(form).getByRole('alert')).toHaveTextContent('Pick at least one category or store.');
    expect((await getSettings()).budgets).toBeUndefined();
  });
});
