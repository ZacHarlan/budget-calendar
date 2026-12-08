import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test } from 'vitest';
import { App } from '../../src/App';
import { ForecastPage } from '../../src/components/forecast/ForecastPage';
import { createAccount } from '../../src/db/accountRepo';
import { bulkCreateTransactions } from '../../src/db/transactionRepo';
import { listRules } from '../../src/db/recurringRepo';
import { getSettings } from '../../src/db/settingsRepo';
import { addDaysISO, todayISO } from '../../src/services/dateUtils';
import { db } from '../support/testDb';
import { goTo } from '../support/navigate';

/** A paycheck every two weeks and a monthly bill, both clearly established. */
beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  const accountId = await createAccount({
    name: 'Checking', startingBalanceCents: 200_000, startingBalanceDate: todayISO(), createdAt: new Date().toISOString(),
  });
  const tx = (date: string, amountCents: number, description: string, category: string) =>
    ({ accountId, date, description, amountCents, category, source: 'simplefin' as const, createdAt: new Date().toISOString() });

  const rows = [];
  for (let i = 1; i <= 6; i += 1) rows.push(tx(addDaysISO(todayISO(), -14 * i), 250_000, 'DEPOSIT ACH ACME PAYROLL TYPE: PAYROLL ID: 1234567890 CO: ACME PAYROLL', 'Income'));
  for (let i = 1; i <= 4; i += 1) rows.push(tx(addDaysISO(todayISO(), -30 * i), -120_000, 'WITHDRAWAL ACH BIG RENT TYPE: PAYMENT ID: 1234567890 CO: BIG RENT', 'Housing'));
  await bulkCreateTransactions(rows);
});

describe('ForecastPage', () => {
  test('finds what repeats and lays out the months ahead', async () => {
    render(<ForecastPage filter="all" />);

    const income = await screen.findByRole('region', { name: 'Expected income' });
    expect(within(income).getByText(/Acme Payroll/)).toBeInTheDocument();
    expect(within(income).getByText(/every 2 weeks/)).toBeInTheDocument();
    expect(within(income).getByText('+$2,500.00')).toBeInTheDocument();

    const expenses = screen.getByRole('region', { name: 'Expected expenses' });
    expect(within(expenses).getByText(/Big Rent/)).toBeInTheDocument();
    expect(within(expenses).getByText('−$1,200.00')).toBeInTheDocument();

    // Six months by default, with income and expenses projected into each.
    const table = screen.getByRole('region', { name: 'Month by month' });
    expect(within(table).getAllByRole('row')).toHaveLength(7); // header + 6 months
    expect(within(table).getAllByRole('img', { name: / income: / }).length).toBeGreaterThan(0);
    // The current month is part history, part forecast — and says so.
    const [, current] = within(table).getAllByRole('row');
    expect(current).toHaveTextContent(/through .* \+ rest of month/);
    expect(within(current!).getAllByText(/so far$/)).toHaveLength(4); // in, out, cards & transfers, net
    expect(within(table).getByRole('columnheader', { name: 'Cards & transfers' })).toBeInTheDocument();
  });

  test('turning an item off is remembered, and its money is averaged in rather than projected on dates', async () => {
    const user = userEvent.setup();
    render(<ForecastPage filter="all" />);

    const tile = () => screen.getByText('Expected each month', { selector: 'p' }).parentElement!;
    await waitFor(() => expect(tile()).toHaveTextContent(/\+\$/));
    expect(tile()).toHaveTextContent('~$0.00/mo other income');

    const payroll = await screen.findByRole('checkbox', { name: 'Include Acme Payroll in the forecast' });
    await user.click(payroll);
    // The paychecks did arrive: with no schedule they become irregular income (6 × $2,500 over 90 days).
    await waitFor(() => expect(tile()).toHaveTextContent('~$5,000.00/mo other income'));
    expect(payroll).not.toBeChecked();
    // Saved, so safe to spend and the emails leave it out too — and it is still off next time.
    expect((await getSettings()).ignoredRecurring).toEqual([expect.stringMatching(/^Acme Payroll\|in\|/)]);

    await user.click(payroll);
    await waitFor(() => expect(tile()).toHaveTextContent('~$0.00/mo other income'));
    expect((await getSettings()).ignoredRecurring).toEqual([]);
  });

  test('what if: a pretend payment is compared with the plan month by month — and nothing is saved', async () => {
    const user = userEvent.setup();
    render(<ForecastPage filter="all" />);
    const card = await screen.findByRole('region', { name: 'What if' });
    const form = within(card).getByRole('form', { name: 'Add a what-if' });

    // An amount is needed, and a day after today.
    await user.click(within(form).getByRole('button', { name: 'Try it' }));
    expect(within(card).getByRole('alert')).toHaveTextContent('Enter an amount');

    await user.type(within(form).getByRole('textbox', { name: 'What' }), 'Car payment');
    await user.type(within(form).getByRole('textbox', { name: 'Amount ($)' }), '600');
    await user.click(within(form).getByRole('button', { name: 'Try it' }));

    expect(within(within(card).getByRole('list', { name: 'What-ifs being tried' })).getByText('Car payment')).toBeInTheDocument();
    const table = within(card).getByRole('table', { name: 'What-if, month by month' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(6);
    // $600 a month from tomorrow: by the last of six months, five or six payments have gone out.
    expect(rows[5]).toHaveTextContent(/−\$3,(000|600)\.00$/);
    expect(within(card).getByRole('status')).toHaveTextContent(/^.*Lowest point: .* as planned it is /);

    // The plan's own table and the saved data are untouched.
    expect(await listRules()).toEqual([]);
    expect((await getSettings()).ignoredRecurring ?? []).toEqual([]);

    await user.click(within(card).getByRole('button', { name: 'Remove Car payment' }));
    expect(within(card).queryByRole('table', { name: 'What-if, month by month' })).toBeNull();
  });

  test('what if: money in, one time, on a day — the later months end that much higher', async () => {
    const user = userEvent.setup();
    render(<ForecastPage filter="all" />);
    const card = await screen.findByRole('region', { name: 'What if' });
    const form = within(card).getByRole('form', { name: 'Add a what-if' });
    await user.selectOptions(within(form).getByRole('combobox', { name: 'How often' }), 'once');
    await user.selectOptions(within(form).getByRole('combobox', { name: 'Money out or in' }), 'in');
    await user.type(within(form).getByRole('textbox', { name: 'Amount ($)' }), '1500');
    // The date box is "On" for a one-time item, and starts at tomorrow.
    expect(within(form).getByLabelText('On')).toHaveValue(addDaysISO(todayISO(), 1));
    await user.click(within(form).getByRole('button', { name: 'Try it' }));

    const rows = within(within(card).getByRole('table', { name: 'What-if, month by month' })).getAllByRole('row').slice(1);
    expect(rows[5]).toHaveTextContent(/\+\$1,500\.00$/);
    // With no name typed, it is named for what it is.
    expect(within(within(card).getByRole('list', { name: 'What-ifs being tried' })).getByText('Money in')).toBeInTheDocument();
    await user.click(within(card).getByRole('button', { name: 'Clear all' }));
    expect(within(card).queryByRole('list', { name: 'What-ifs being tried' })).toBeNull();
  });

  test('warns about the low point when the balance is projected to run short', async () => {
    // Rent every month against a small balance and no income.
    await Promise.all(db.tables.map((table) => table.clear()));
    const accountId = await createAccount({
      name: 'Checking', startingBalanceCents: 150_000, startingBalanceDate: todayISO(), createdAt: new Date().toISOString(),
    });
    await bulkCreateTransactions(
      [1, 2, 3, 4].map((i) => ({
        accountId, date: addDaysISO(todayISO(), -30 * i), description: 'WITHDRAWAL ACH BIG RENT TYPE: PAYMENT ID: 1234567890 CO: BIG RENT',
        amountCents: -120_000, category: 'Housing', source: 'simplefin' as const, createdAt: new Date().toISOString(),
      })),
    );
    render(<ForecastPage filter="all" />);

    const warning = await screen.findByRole('note');
    expect(warning).toHaveTextContent(/below your \$100\.00 threshold/);
    expect(warning).toHaveTextContent(/avoids the overdraft fee/);
  });

  test('saving turns the ticked items into recurring entries the calendar shows', async () => {
    const user = userEvent.setup();
    render(<ForecastPage filter="all" />);

    await user.click(await screen.findByRole('button', { name: /Add 2 to the calendar/ }));
    expect(await screen.findByRole('status')).toHaveTextContent('Added 2 recurring entries');

    const rules = await listRules();
    expect(rules.map((r) => [r.description, r.amountCents, r.frequency.kind]).sort()).toEqual([
      ['Acme Payroll', 250_000, 'weekly'],
      ['Big Rent', -120_000, 'monthlyDay'],
    ]);
    // Once saved they are no longer proposals — they are already in the forecast.
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Expected income' })).not.toBeInTheDocument());
    expect(screen.getByText(/already saved as a recurring entry/)).toBeInTheDocument();
  }, 15_000);

  test('says so plainly when there is nothing regular enough to predict', async () => {
    await Promise.all(db.tables.map((table) => table.clear()));
    await createAccount({ name: 'Checking', startingBalanceCents: 0, startingBalanceDate: todayISO(), createdAt: new Date().toISOString() });
    render(<ForecastPage filter="all" />);
    expect(await screen.findByText(/Nothing repeats often enough to predict yet/)).toBeInTheDocument();
  });
});

describe('ForecastPage — which accounts', () => {
  test('with a debt in view it is a net-worth view: no overdraft warning, and it says why', async () => {
    const accountId = (await db.accounts.toArray())[0]!.id!;
    await createAccount({ name: 'Visa', startingBalanceCents: -1_400_000, startingBalanceDate: todayISO(), createdAt: new Date().toISOString() });
    render(<ForecastPage filter="all" />);
    expect(await screen.findByText(/All accounts together, debts included/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Lowest point ahead', { selector: 'p' })).toBeInTheDocument());
    expect(screen.queryByRole('note')).not.toBeInTheDocument();

    // The checking account alone is where an overdraft can happen.
    render(<ForecastPage filter={[accountId]} />);
    expect(await screen.findAllByText(/Acme Payroll/)).not.toHaveLength(0);
  });

  test('REGRESSION: month rows flag a low point only where it means an overdraft', async () => {
    await createAccount({ name: 'Visa', startingBalanceCents: -1_400_000, startingBalanceDate: todayISO(), createdAt: new Date().toISOString() });
    render(<ForecastPage filter="all" />);
    const table = await screen.findByRole('region', { name: 'Month by month' });
    // Every month's net-worth low is far below the threshold — and that is not an overdraft.
    await waitFor(() => expect(within(table).getAllByRole('row').length).toBeGreaterThan(1));
    expect(within(table).queryByText('⚠')).not.toBeInTheDocument();
    expect(table).not.toHaveTextContent('⚠');
  });

  test('a single card says it is a debt view, not "all accounts"', async () => {
    const card = await createAccount({ name: 'Visa', startingBalanceCents: -1_400_000, startingBalanceDate: todayISO(), createdAt: new Date().toISOString() });
    render(<ForecastPage filter={[card]} />);
    expect(await screen.findByText(/This account is owed/)).toBeInTheDocument();
    expect(screen.queryByText(/All accounts together/)).not.toBeInTheDocument();
  });

  test('the low point reads as a date, not "01th"', async () => {
    render(<ForecastPage filter="all" />);
    const table = await screen.findByRole('region', { name: 'Month by month' });
    await waitFor(() => expect(within(table).getAllByRole('row').length).toBeGreaterThan(1));
    expect(table.textContent).not.toMatch(/\d(?:1th|2th|3th)\b|\b0\dth\b/);
    expect(table.textContent).toMatch(/[A-Z][a-z]{2} \d{1,2}(?!\d)/); // "Oct 1"
  });
});

describe('ForecastPage — needs attention, and where everyday money goes', () => {
  test('a monthly bill that has not come out on time is flagged before a late fee lands', async () => {
    const accountId = (await db.accounts.toArray())[0]!.id!;
    // Paid ~100, 70 and 40 days ago; the next was due ~10 days ago and has not happened —
    // clearly past the grace days and inside one cycle, whatever today's date is.
    await bulkCreateTransactions(
      [100, 70, 40].map((daysAgo) => ({
        accountId, date: addDaysISO(todayISO(), -daysAgo), description: 'WITHDRAWAL ACH PHONE CO TYPE: PAYMENT ID: 1234567890 CO: PHONE CO',
        amountCents: -8_000, category: 'Phone & Internet', source: 'simplefin' as const, createdAt: new Date().toISOString(),
      })),
    );
    render(<ForecastPage filter={[accountId]} />);
    const attention = await screen.findByRole('region', { name: 'Needs attention' });
    expect(attention).toHaveTextContent(/Phone Co usually goes out around/);
    expect(attention).toHaveTextContent(/a late fee may follow/);
  });

  test('everyday spending is broken down by category', async () => {
    const accountId = (await db.accounts.toArray())[0]!.id!;
    await bulkCreateTransactions([
      { accountId, date: addDaysISO(todayISO(), -10), description: 'DEBIT CARD HY-VEE 1234 MAPLE GROVES KS', amountCents: -90_000, category: 'Groceries', source: 'simplefin' as const, createdAt: '' },
      { accountId, date: addDaysISO(todayISO(), -12), description: 'DEBIT CARD OLIVE GARDEN 55 MAPLE GROVES KS', amountCents: -30_000, category: 'Dining & Takeout', source: 'simplefin' as const, createdAt: '' },
    ]);
    render(<ForecastPage filter={[accountId]} />);
    const card = await screen.findByRole('region', { name: /Everyday spending — about/ });
    const bars = within(card).getAllByRole('img').map((bar) => bar.getAttribute('aria-label'));
    expect(bars).toEqual(['Groceries: $300.00 a month', 'Dining & Takeout: $100.00 a month']);
  });
});

describe('App navigation — forecast', () => {
  test('the Forecast tab opens it and the calendar still works', async () => {
    const user = userEvent.setup();
    render(<App />);
    await goTo(user, 'Plan', 'Forecast');
    expect(await screen.findByRole('heading', { name: 'Forecast' })).toBeInTheDocument();

    await goTo(user, 'Calendar');
    expect(await screen.findByLabelText('Month agenda')).toBeInTheDocument();
  });
});
