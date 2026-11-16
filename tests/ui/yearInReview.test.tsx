import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ReportsPage } from '../../src/components/reports/ReportsPage';
import { createAccount } from '../../src/db/accountRepo';
import { getAiSummary } from '../../src/db/aiRepo';
import { bulkCreateTransactions } from '../../src/db/transactionRepo';
import { addDaysISO, formatMonthYear, todayISO } from '../../src/services/dateUtils';
import { formatCentsAbs } from '../../src/services/money';
import { db } from '../support/testDb';

const today = todayISO();
const thisYear = Number(today.slice(0, 4));
const tile = (label: string) => screen.getByText(label, { selector: 'p' }).parentElement!;

// More than three years of pay, rent and groceries every 30 days, plus one purchase today (so the year is never empty,
// even on January 1), and a card being paid down.
beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  const checking = await createAccount({ name: 'Checking', startingBalanceCents: 900_000, startingBalanceDate: today, createdAt: '' });
  const card = await createAccount({ name: 'Northwind Card', kind: 'debt', startingBalanceCents: -400_000, startingBalanceDate: today, createdAt: '' });
  const row = (accountId: number, daysAgo: number, description: string, amountCents: number, category: string) =>
    ({ accountId, date: addDaysISO(today, -daysAgo), description, amountCents, category, source: 'simplefin' as const, createdAt: '' });
  await bulkCreateTransactions([
    row(checking, 0, 'SUNRISE BISTRO', -5_000, 'Dining'),
    ...Array.from({ length: 40 }, (_, i) => [
      row(checking, 30 * (i + 1), 'ACME PAYROLL', 400_000, 'Income'),
      row(checking, 30 * (i + 1), 'BIG RENT', -150_000, 'Housing'),
      row(checking, 30 * (i + 1), 'CORNER GROCER', -60_000, 'Groceries'),
      row(checking, 30 * (i + 1), 'ONLINE PAYMENT TO CARD', -30_000, 'Credit Card Payments'),
      row(card, 30 * (i + 1), 'PAYMENT THANK YOU', 30_000, 'Credit Card Payments'),
    ]).flat(),
  ]);
});

describe('Reports → Year in review', () => {
  test('this year so far: the tiles are the Reports totals for it, beside the same days last year', async () => {
    const summary = await getAiSummary(`${thisYear}-01-01`, today);
    render(<ReportsPage report="year" onJumpToDate={vi.fn()} />);
    expect(await screen.findByRole('heading', { name: 'Year in review' })).toBeInTheDocument();
    await waitFor(() => expect(tile('Came in')).toHaveTextContent(formatCentsAbs(summary.incomeCents)));
    expect(tile('Went out')).toHaveTextContent(formatCentsAbs(summary.spendingCents));
    expect(screen.getByText(new RegExp(`^${thisYear} so far: `))).toBeInTheDocument();
    // Transfers and card payments are in neither figure.
    expect(summary.spendingCents % 5_000).toBe(0);
    expect(tile('Went out')).toHaveTextContent(new RegExp(`(than|as) the same days of ${thisYear - 1}`));

    // Where it went: every category the summary has, with its own figure.
    const where = screen.getByRole('region', { name: 'Where it went' });
    for (const category of summary.byCategory.filter((entry) => entry.spentCents > 0)) {
      expect(within(where).getByRole('img', { name: `${category.category}: ${formatCentsAbs(category.spentCents)}` })).toBeInTheDocument();
    }
    expect(within(where).queryByText('Income')).toBeNull();
    expect(within(screen.getByRole('region', { name: 'Biggest purchases' })).getAllByRole('listitem').length).toBeGreaterThan(0);
  });

  test('last year, whole: its own totals, compared with the year before, with net worth and debt from December to December', async () => {
    const user = userEvent.setup();
    const lastYear = thisYear - 1;
    const summary = await getAiSummary(`${lastYear}-01-01`, `${lastYear}-12-31`);
    render(<ReportsPage report="year" onJumpToDate={vi.fn()} />);
    const picker = await screen.findByRole('combobox', { name: 'Year' });
    await waitFor(() => expect(within(picker).getAllByRole('option').length).toBeGreaterThanOrEqual(3));
    await user.selectOptions(picker, String(lastYear));

    expect(await screen.findByText(`All of ${lastYear}.`)).toBeInTheDocument();
    expect(tile('Came in')).toHaveTextContent(formatCentsAbs(summary.incomeCents));
    expect(tile('Went out')).toHaveTextContent(formatCentsAbs(summary.spendingCents));
    expect(tile('Kept')).toHaveTextContent(formatCentsAbs(summary.incomeCents - summary.spendingCents));
    expect(tile('Came in')).toHaveTextContent(new RegExp(`(than|as) ${lastYear - 1}$`));

    // Twelve months, each with its bars; the months' in and out add up to the tiles.
    const months = screen.getByRole('region', { name: 'Month by month' });
    expect(within(months).getAllByRole('row')).toHaveLength(13);
    expect(summary.byMonth.reduce((sum, month) => sum + month.incomeCents, 0)).toBe(summary.incomeCents);
    expect(within(months).getByText(/^Best month: /)).toBeInTheDocument();

    // The card went down by $300 every 30 days: twelve or thirteen of those in a year.
    const worth = screen.getByRole('region', { name: 'Debt and net worth' });
    expect(worth).toHaveTextContent(`at the end of ${formatMonthYear(`${lastYear - 1}-12-01`)}`);
    expect(worth).toHaveTextContent(/\$(3,600|3,900)\.00 paid down/);
  });

  test('a year with nothing in it says so', async () => {
    await Promise.all(db.tables.map((table) => table.clear()));
    await createAccount({ name: 'Checking', startingBalanceCents: 900_000, startingBalanceDate: today, createdAt: '' });
    render(<ReportsPage report="year" onJumpToDate={vi.fn()} />);
    expect(await screen.findByText(`Nothing in ${thisYear} yet.`)).toBeInTheDocument();
  });
});
