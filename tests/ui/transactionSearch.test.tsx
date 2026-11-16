import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test } from 'vitest';
import { App } from '../../src/App';
import { createAccount } from '../../src/db/accountRepo';
import { bulkCreateTransactions } from '../../src/db/transactionRepo';
import { addMonthsISO, formatMonthYear, monthStartISO, todayISO } from '../../src/services/dateUtils';
import { db } from '../support/testDb';
import { goTo } from '../support/navigate';

const SUNRISE = 'WITHDRAWAL ACH SUNRISE FAMILY CH TYPE: PAYMENT ID: 1234567890 CO: SUNRISE FAMILY CH';
const thisMonth = monthStartISO(todayISO());
const twoMonthsAgo = addMonthsISO(thisMonth, -2);
const day = (monthStart: string, dayOfMonth: string) => `${monthStart.slice(0, 8)}${dayOfMonth}`;

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  const accountId = await createAccount({ name: 'Checking', startingBalanceCents: 500_000, startingBalanceDate: twoMonthsAgo, createdAt: new Date().toISOString() });
  const tx = (date: string, description: string, amountCents: number) =>
    ({ accountId, date, description, amountCents, source: 'simplefin' as const, createdAt: new Date().toISOString() });
  await bulkCreateTransactions([
    tx(day(twoMonthsAgo, '05'), SUNRISE, -5_000),
    tx(day(thisMonth, '02'), SUNRISE, -7_500),
    tx(day(thisMonth, '02'), 'DEBIT CARD HY-VEE MAPLE GROVES 1234 MAPLE GROVES KS', -8_421),
  ]);
});

const searchBox = () => screen.getByRole('searchbox', { name: 'Search transactions' });

describe('transaction search', () => {
  test('"when did we pay sunrise": lists every payment across months with a total', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.type(searchBox(), 'sunrise');

    const results = await screen.findByRole('region', { name: 'Search results' });
    expect(await within(results).findByText(/matches/)).toHaveTextContent('2 matches · −$125.00 total');
    expect(within(results).getByRole('heading', { name: new RegExp(formatMonthYear(thisMonth)) })).toBeInTheDocument();
    expect(within(results).getByRole('heading', { name: new RegExp(formatMonthYear(twoMonthsAgo)) })).toBeInTheDocument();
    expect(within(results).getAllByRole('button')).toHaveLength(2);
    expect(within(results).queryByText(/HY-VEE/)).not.toBeInTheDocument();
  });

  test('picking a result jumps the calendar to that month and day, and marks the matching entry', async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(screen.getByRole('button', { name: formatMonthYear(thisMonth) })).toBeInTheDocument();

    await user.type(searchBox(), 'sunrise');
    const results = await screen.findByRole('region', { name: 'Search results' });
    const older = (await within(results).findAllByRole('button')).at(-1)!;
    expect(older).toHaveTextContent('−$50.00');
    await user.click(older);

    // Calendar moved two months back; the list closed but the search (and highlights) remain.
    expect(await screen.findByRole('button', { name: formatMonthYear(twoMonthsAgo) })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Search results' })).not.toBeInTheDocument();
    expect(searchBox()).toHaveValue('sunrise');

    const dayDetail = await screen.findByRole('dialog');
    // Chips show the parsed, readable name — and the ring still lands on the right one.
    const entry = await within(dayDetail).findByRole('button', { name: /Sunrise Family Ch/ });
    expect(entry).not.toHaveTextContent('WITHDRAWAL ACH');
    expect(entry).toHaveAttribute('data-search-match', 'true');
  });

  test('only matching entries are highlighted on the calendar', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.type(searchBox(), 'sunrise');
    await waitFor(() => expect(document.querySelectorAll('[data-search-match]').length).toBeGreaterThan(0));
    for (const chip of document.querySelectorAll('[data-search-match]')) expect(chip).toHaveTextContent(/Sunrise/);
    expect(screen.getAllByRole('button', { name: /Hy-Vee/ })[0]).not.toHaveAttribute('data-search-match');
  });

  test('no match explains what can be searched; Escape closes the list, then clears the search', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.type(searchBox(), 'zzzz');
    expect(await screen.findByText(/Nothing matches/)).toHaveTextContent('exact amount like 45.99');

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('region', { name: 'Search results' })).not.toBeInTheDocument();
    expect(searchBox()).toHaveValue('zzzz');
    await user.keyboard('{Escape}');
    expect(searchBox()).toHaveValue('');
  });

  test('an amount finds the charge; "/" focuses search from the page', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByLabelText('Month agenda');
    await user.keyboard('/');
    expect(searchBox()).toHaveFocus();
    await user.keyboard('84.21');
    const results = await screen.findByRole('region', { name: 'Search results' });
    expect(await within(results).findByText(/match/)).toHaveTextContent('1 match · −$84.21 total');
  });

  test('search is hidden on the Reports view', async () => {
    const user = userEvent.setup();
    render(<App />);
    await goTo(user, 'Reports');
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
  });
});
