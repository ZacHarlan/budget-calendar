import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ReportsPage } from '../../src/components/reports/ReportsPage';
import { createAccount } from '../../src/db/accountRepo';
import { bulkCreateTransactions } from '../../src/db/transactionRepo';
import { addDaysISO, formatMonthYear, todayISO } from '../../src/services/dateUtils';
import { db } from '../support/testDb';

// Two debts paid down every 30 days (whatever today is), and an account that holds money.
beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  const today = todayISO();
  await createAccount({ name: 'Checking', startingBalanceCents: 300_000, startingBalanceDate: today, createdAt: '' });
  const card = await createAccount({ name: 'Northwind Card', kind: 'debt', startingBalanceCents: -400_000, startingBalanceDate: today, aprBps: 2_400, minimumPaymentCents: 10_000, createdAt: '' });
  const loan = await createAccount({ name: 'Acme Loan', kind: 'debt', startingBalanceCents: -200_000, startingBalanceDate: today, aprBps: 600, minimumPaymentCents: 15_000, createdAt: '' });
  await bulkCreateTransactions(
    [30, 60, 90].flatMap((daysAgo) => [
      { accountId: card, date: addDaysISO(today, -daysAgo), description: 'PAYMENT THANK YOU', amountCents: 30_000, source: 'simplefin' as const, createdAt: '' },
      { accountId: loan, date: addDaysISO(today, -daysAgo), description: 'LOAN PAYMENT', amountCents: 15_000, source: 'simplefin' as const, createdAt: '' },
    ]),
  );
});

const tile = (label: string) => screen.getByText(label).parentElement!;

describe('Reports → Debt burn-down', () => {
  test('REGRESSION: imported history is shown — the chart opens on all of it, and a shorter range says what it hides', async () => {
    const user = userEvent.setup();
    const today = todayISO();
    const card = (await db.accounts.toArray()).find((account) => account.name === 'Northwind Card')!.id!;
    // Three years ago, from an imported statement.
    const old = addDaysISO(today, -3 * 365);
    await bulkCreateTransactions([{ accountId: card, date: old, description: 'NORTHWIND STORE', amountCents: -5_000, source: 'import' as const, createdAt: '' }]);
    render(<ReportsPage report="burndown" onJumpToDate={vi.fn()} />);
    await screen.findByRole('heading', { name: 'Debt burn-down' });

    expect(screen.getByRole('radio', { name: 'All' })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('button', { name: 'Show as a table' }));
    const firstMonth = formatMonthYear(`${old.slice(0, 7)}-01`);
    expect(within(screen.getByRole('table')).getByText(firstMonth)).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: '1 year' }));
    expect(within(screen.getByRole('table')).queryByText(firstMonth)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: new RegExp(`History goes back to ${firstMonth}`) }));
    expect(screen.getByRole('radio', { name: 'All' })).toHaveAttribute('aria-checked', 'true');
  });

  test('what is owed now and when it ends — and moving the payment moves the end', async () => {
    const user = userEvent.setup();
    render(<ReportsPage report="burndown" onJumpToDate={vi.fn()} />);
    expect(await screen.findByRole('heading', { name: 'Debt burn-down' })).toBeInTheDocument();
    expect(tile('Owed now')).toHaveTextContent('$6,000.00');
    const atPace = tile('Debt-free').textContent;
    expect(atPace).toMatch(/20\d\d/);
    expect(screen.getByText('your current pace')).toBeInTheDocument();

    const slider = screen.getByRole('slider', { name: 'Paying each month' });
    fireEvent.change(slider, { target: { value: slider.getAttribute('max') } });
    await waitFor(() => expect(tile('Debt-free').textContent).not.toBe(atPace));
    await user.click(screen.getByRole('button', { name: /Back to your pace/ }));
    expect(tile('Debt-free').textContent).toBe(atPace);

    await user.click(screen.getByRole('radio', { name: 'Smallest balance first' }));
    expect(screen.getByRole('radio', { name: 'Smallest balance first' })).toHaveAttribute('aria-checked', 'true');
  });

  test('by debt, as a table, and readable from the keyboard', async () => {
    const user = userEvent.setup();
    render(<ReportsPage report="burndown" onJumpToDate={vi.fn()} />);
    await screen.findByRole('heading', { name: 'Debt burn-down' });

    await user.click(screen.getByRole('radio', { name: 'By debt' }));
    const legend = screen.getByRole('list', { name: 'Legend' });
    expect(within(legend).getByText('Northwind Card')).toBeInTheDocument();
    expect(within(legend).getByText('Acme Loan')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show as a table' }));
    const table = screen.getByRole('table');
    expect(within(table).getByRole('columnheader', { name: 'Northwind Card' })).toBeInTheDocument();
    expect(within(table).getAllByText('plan').length).toBeGreaterThan(0);

    const chart = screen.getByRole('group', { name: /Debt burn-down chart/ });
    act(() => chart.focus());
    expect(await within(chart).findByRole('status')).toHaveTextContent(/today/);
    expect(within(chart).getByRole('status')).toHaveTextContent('$6,000.00');
    await user.keyboard('{ArrowRight}');
    expect(within(chart).getByRole('status')).toHaveTextContent(/plan/);
    expect(within(chart).getByRole('status')).toHaveTextContent('Northwind Card');
  });

  test('by lender: a stacked band per account, grouped by company, with each lender\'s total — and the debts it leaves out named', async () => {
    const user = userEvent.setup();
    const today = todayISO();
    const autoLoan = await createAccount({ name: 'Acme Lending – Auto Loan', kind: 'debt', startingBalanceCents: -900_000, startingBalanceDate: today, aprBps: 500, minimumPaymentCents: 30_000, createdAt: '' });
    const lineOfCredit = await createAccount({ name: 'Acme Lending – Line', kind: 'debt', startingBalanceCents: -100_000, startingBalanceDate: today, aprBps: 1_200, minimumPaymentCents: 5_000, createdAt: '' });
    await bulkCreateTransactions([
      { accountId: autoLoan, date: addDaysISO(today, -30), description: 'LOAN PAYMENT', amountCents: 30_000, source: 'simplefin' as const, createdAt: '' },
      // The line's history is much older than the loan's.
      { accountId: lineOfCredit, date: addDaysISO(today, -400), description: 'ADVANCE', amountCents: -100_000, source: 'import' as const, createdAt: '' },
    ]);
    render(<ReportsPage report="burndown" onJumpToDate={vi.fn()} />);
    await screen.findByRole('heading', { name: 'Debt burn-down' });

    await user.click(screen.getByRole('radio', { name: 'By lender' }));
    // Each account its own band; Acme Lending's two kept together under its name.
    const acme = within(screen.getByRole('list', { name: 'Legend' })).getByRole('list', { name: 'Acme Lending' });
    expect(within(acme).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Auto Loan', 'Line']);

    await user.click(screen.getByRole('button', { name: 'Show as a table' }));
    const table = screen.getByRole('table');
    expect(within(table).getByRole('columnheader', { name: 'Auto Loan' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Line' })).toBeInTheDocument();

    // Today, the readout gives the lender's total and what it is made of.
    const chart = screen.getByRole('group', { name: /Debt burn-down chart/ });
    act(() => chart.focus());
    const today_ = within(chart).getByRole('status');
    expect(today_).toHaveTextContent(/\$10,000\.00Acme Lending/);
    expect(today_).toHaveTextContent(/\$9,000\.00Auto Loan/);
    expect(today_).toHaveTextContent(/\$1,000\.00Line/);

    // A year ago only the line was tracked: the tooltip says the loan is left out.
    await user.keyboard('{Home}');
    expect(within(chart).getByRole('status')).toHaveTextContent(/Not tracked yet: .*Acme Lending – Auto Loan/);
  });
});

