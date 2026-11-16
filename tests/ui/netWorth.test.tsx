import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { AppHeader } from '../../src/components/layout/AppHeader';
import { ReportsPage } from '../../src/components/reports/ReportsPage';
import { niceRange } from '../../src/components/reports/NetWorthChart';
import { createAccount } from '../../src/db/accountRepo';
import { bulkCreateTransactions } from '../../src/db/transactionRepo';
import { addDaysISO, formatMonthYear, todayISO } from '../../src/services/dateUtils';
import { db } from '../support/testDb';

const today = todayISO();
const tile = (label: string) => screen.getByText(label).parentElement!;

// Checking with a paycheck every 30 days for a year and a half, and a card owing $4,000 paid down $300 at a time.
beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  const checking = await createAccount({ name: 'Checking', startingBalanceCents: 900_000, startingBalanceDate: today, createdAt: '' });
  const card = await createAccount({ name: 'Northwind Card', kind: 'debt', startingBalanceCents: -400_000, startingBalanceDate: today, createdAt: '' });
  await bulkCreateTransactions([
    ...Array.from({ length: 18 }, (_, i) => ({ accountId: checking, date: addDaysISO(today, -30 * (i + 1)), description: 'ACME PAYROLL', amountCents: 40_000, source: 'simplefin' as const, createdAt: '' })),
    ...Array.from({ length: 18 }, (_, i) => ({ accountId: card, date: addDaysISO(today, -30 * (i + 1)), description: 'PAYMENT THANK YOU', amountCents: 30_000, source: 'simplefin' as const, createdAt: '' })),
  ]);
});

describe('Reports → Net worth', () => {
  test('today’s figure is held minus owed, and the tiles, the chart and the table say the same', async () => {
    render(<ReportsPage report="networth" onJumpToDate={vi.fn()} />);
    expect(await screen.findByRole('heading', { name: 'Net worth' })).toBeInTheDocument();
    expect(tile('Net worth today')).toHaveTextContent('$5,000.00');
    expect(tile('Net worth today')).toHaveTextContent('$9,000.00 held − $4,000.00 owed');
    // Every month both accounts gained $700 between them (pay in, debt down).
    expect(tile('Since last month')).toHaveTextContent(/\+\$\d/);
    // 11 to 13 of those 30-day steps fall between the end of that month a year ago and today, whatever today is.
    expect(tile('Over a year')).toHaveTextContent(/\+\$(7,700|8,400|9,100)\.00/);

    const months = screen.getByRole('region', { name: 'The months' });
    const [, thisMonth] = within(months).getAllByRole('row');
    expect(thisMonth).toHaveTextContent(`${formatMonthYear(today)}today`);
    expect(thisMonth).toHaveTextContent('$9,000.00$4,000.00$5,000.00');
    expect(screen.getByRole('img', { name: /^Net worth, .* to / })).toBeInTheDocument();
  });

  test('the chart reads month by month with the arrow keys: net worth with what is held and owed', async () => {
    render(<ReportsPage report="networth" onJumpToDate={vi.fn()} />);
    const chart = await screen.findByRole('group', { name: /Net worth chart/ });
    fireEvent.focus(chart);
    const tip = within(chart).getByRole('status');
    expect(tip).toHaveTextContent(`${formatMonthYear(today)} · today`);
    expect(tip).toHaveTextContent('$5,000.00');
    expect(tip).toHaveTextContent('Held $9,000.00');
    expect(tip).toHaveTextContent('Owed $4,000.00');
    fireEvent.keyDown(chart, { key: 'ArrowLeft' });
    expect(within(chart).getByRole('status')).not.toHaveTextContent('today');
    fireEvent.keyDown(chart, { key: 'End' });
    expect(within(chart).getByRole('status')).toHaveTextContent('today');
  });

  test('a shorter range hides older months and says so; each account can be shown', async () => {
    const user = userEvent.setup();
    render(<ReportsPage report="networth" onJumpToDate={vi.fn()} />);
    const months = await screen.findByRole('region', { name: 'The months' });
    const all = within(months).getAllByRole('row').length;
    expect(all).toBeGreaterThan(13);
    await user.click(screen.getByRole('radio', { name: '1 year' }));
    expect(within(months).getAllByRole('row')).toHaveLength(13); // header + 12 months
    expect(screen.getByText(/History goes back to/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show all of it' }));
    expect(within(months).getAllByRole('row')).toHaveLength(all);

    await user.click(screen.getByRole('checkbox', { name: 'Show each account' }));
    expect(within(months).getByRole('columnheader', { name: 'Northwind Card' })).toBeInTheDocument();
    expect(within(months).getAllByRole('row')[1]).toHaveTextContent('$9,000.00−$4,000.00$9,000.00$4,000.00$5,000.00');
  });

  test('an account connected later: the months before it are marked, and no change is measured from them', async () => {
    await createAccount({ name: 'Savings', startingBalanceCents: 250_000, startingBalanceDate: today, createdAt: '' });
    render(<ReportsPage report="networth" onJumpToDate={vi.fn()} />);
    expect(await screen.findByText(/Gray months leave an account out/)).toHaveTextContent('Savings');
    expect(tile('Net worth today')).toHaveTextContent('$7,500.00');
    expect(tile('Since last month')).toHaveTextContent('—');
    expect(tile('Since it was all counted')).toHaveTextContent('this is the first month with every account');
    expect(screen.getAllByText('not every account yet').length).toBeGreaterThan(12);
  });

  test('with no accounts it says how to begin', async () => {
    await Promise.all(db.tables.map((table) => table.clear()));
    render(<ReportsPage report="networth" onJumpToDate={vi.fn()} />);
    expect(await screen.findByText(/No accounts yet/)).toBeInTheDocument();
  });
});

test('Net worth is a Reports page in the header', async () => {
  const user = userEvent.setup();
  const onViewChange = vi.fn();
  render(
    <AppHeader view="spending" onViewChange={onViewChange} accounts={[]} filter="all" filterLabel="All combined" onFilterChange={vi.fn()} onSyncBank={vi.fn()}
      onManageAccounts={vi.fn()} onManageRecurring={vi.fn()} onOpenSettings={vi.fn()} monthAnchor={today} onMonthChange={vi.fn()} />,
  );
  await user.click(within(screen.getByRole('navigation', { name: 'Reports pages' })).getByRole('button', { name: 'Net worth' }));
  expect(onViewChange).toHaveBeenLastCalledWith('networth');
});

test('the axis always holds zero and lands on round steps', () => {
  expect(niceRange(-1_240_000, 3_800_000)).toEqual({ bottom: -2_000_000, top: 4_000_000, step: 2_000_000 });
  expect(niceRange(500_000, 900_000)).toMatchObject({ bottom: 0, top: 1_000_000 });
  expect(niceRange(-900_000, -500_000)).toMatchObject({ bottom: -1_000_000, top: 0 });
  expect(niceRange(0, 0)).toEqual({ bottom: 0, top: 100_00, step: 25_00 });
});
