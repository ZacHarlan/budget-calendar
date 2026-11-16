import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { App } from '../../src/App';
import { DebtPage } from '../../src/components/debt/DebtPage';
import { createAccount, updateAccount } from '../../src/db/accountRepo';
import { bulkCreateTransactions } from '../../src/db/transactionRepo';
import { addDaysISO, todayISO } from '../../src/services/dateUtils';
import { descriptionKey } from '../../server/ai/descriptionKey';
import { getTestBackend } from '../support/backend';
import { db } from '../support/testDb';
import { goTo } from '../support/navigate';

let card: number;
let loan: number;

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  const today = todayISO();
  const make = (name: string, cents: number) => createAccount({ name, startingBalanceCents: cents, startingBalanceDate: today, createdAt: '' });
  const checking = await make('Checking', 300_000);
  card = await make('Northwind Card', -1_200_000);
  loan = await make('Contoso Auto Loan', -1_500_000);
  const tx = (accountId: number, daysAgo: number, amountCents: number, description: string) =>
    ({ accountId, date: addDaysISO(today, -daysAgo), description, amountCents, source: 'simplefin' as const, createdAt: '' });
  await bulkCreateTransactions([
    tx(card, 40, -30_500, 'Interest Charge on Purchases'),
    tx(card, 10, -29_800, 'Interest Charge on Purchases'),
    tx(card, 9, -4_390, 'TICKET SELLER ONLINE'),
    // Thirty days apart whatever today is: one payment a month, never two in one calendar month by accident.
    tx(loan, 60, 52_500, 'PAYMENT FROM SHARE'),
    tx(loan, 30, 52_500, 'PAYMENT FROM SHARE'),
    tx(checking, 5, -100_000, 'WITHDRAWAL ACH TAILSPIN CARD ONLINE TYPE: PAYMENT ID: 1234 CO: TAILSPIN CARD'),
  ]);
  // What the AI learned about that payment: a card payment, to a lender that is not connected.
  const { db: raw } = await getTestBackend();
  await raw.query(`INSERT INTO ai_description_categories (description_key, merchant, category, confidence, model) VALUES ($1, 'Tailspin Bank', 'Credit Card Payments', 0.95, 'm')`, [
    descriptionKey('WITHDRAWAL ACH TAILSPIN CARD ONLINE TYPE: PAYMENT ID: 1234 CO: TAILSPIN CARD'),
  ]);
});

const tile = (label: string) => screen.getByText(label, { selector: 'p' }).parentElement!;

describe('DebtPage', () => {
  const field = (name: string) => screen.getByRole('textbox', { name }) as HTMLInputElement;

  test('rate and minimum fields follow changes made elsewhere', async () => {
    render(<DebtPage />);
    expect(await screen.findByRole('textbox', { name: 'Minimum payment for Contoso Auto Loan' })).toHaveValue('525.00');
    // Changed from another tab, or re-estimated after a sync.
    await updateAccount(loan, { minimumPaymentCents: 60_000, aprBps: 499 });
    await waitFor(() => expect(field('Minimum payment for Contoso Auto Loan')).toHaveValue('600.00'));
    expect(field('Interest rate for Contoso Auto Loan')).toHaveValue('4.99');
  });

  test('REGRESSION: tabbing through a field without typing saves nothing, even if its estimate changes meanwhile', async () => {
    const user = userEvent.setup();
    render(<DebtPage />);
    const rate = await screen.findByRole('textbox', { name: 'Interest rate for Northwind Card' });
    const estimatedMinimum = field('Minimum payment for Northwind Card').value;
    await user.clear(rate);
    await user.type(rate, '10');
    await user.tab(); // into the minimum, which is an estimate that depends on the rate
    expect(document.activeElement).toBe(field('Minimum payment for Northwind Card'));
    await waitFor(async () => expect((await db.accounts.get(card))?.aprBps).toBe(1_000));
    // The estimate moves with the new rate, even while the box has focus…
    await waitFor(() => expect(field('Minimum payment for Northwind Card').value).not.toBe(estimatedMinimum));
    await user.tab(); // …and leaving it untouched saves nothing.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await db.accounts.get(card))?.minimumPaymentCents).toBeUndefined();
    expect(field('Minimum payment for Northwind Card').closest('td')).toHaveTextContent('estimated');
  });

  test('REGRESSION: a rate typed as "5.49%" is taken; nonsense says so instead of silently vanishing', async () => {
    const user = userEvent.setup();
    render(<DebtPage />);
    const rate = await screen.findByRole('textbox', { name: 'Interest rate for Contoso Auto Loan' });
    await user.type(rate, 'abc{Enter}');
    expect(await screen.findByText('Enter a rate like 7.25')).toBeInTheDocument();
    expect(rate).toHaveAttribute('aria-invalid', 'true');
    expect((await db.accounts.get(loan))?.aprBps).toBeUndefined();

    await user.clear(rate);
    await user.type(rate, '5.49%{Enter}');
    await waitFor(async () => expect((await db.accounts.get(loan))?.aprBps).toBe(549));
    expect(screen.queryByText('Enter a rate like 7.25')).not.toBeInTheDocument();
  });

  test('REGRESSION: a save that fails says so, and can simply be tried again', async () => {
    const user = userEvent.setup();
    const realFetch = globalThis.fetch;
    let attempts = 0;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).includes('rpc/updateAccount') && ++attempts === 1) {
        return Response.json({ code: 'error', message: 'The server is busy.' }, { status: 503 });
      }
      return realFetch(input, init);
    });
    render(<DebtPage />);
    const rate = await screen.findByRole('textbox', { name: 'Interest rate for Contoso Auto Loan' });
    await user.type(rate, '7.25{Enter}');
    expect(await screen.findByText('The server is busy.')).toBeInTheDocument();
    expect(rate).toHaveValue('7.25'); // what was typed is still there to retry
    await user.type(rate, '{Enter}');
    await waitFor(async () => expect((await db.accounts.get(loan))?.aprBps).toBe(725));
    expect(attempts).toBe(2);
    spy.mockRestore();
  });

  test('typing the saved value another way ("7.250" for 7.25) saves nothing', async () => {
    const user = userEvent.setup();
    await updateAccount(loan, { aprBps: 725 });
    const realFetch = globalThis.fetch;
    let saves = 0;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).includes('rpc/updateAccount')) saves += 1;
      return realFetch(input, init);
    });
    render(<DebtPage />);
    const rate = await screen.findByRole('textbox', { name: 'Interest rate for Contoso Auto Loan' });
    await waitFor(() => expect(rate).toHaveValue('7.25'));
    await user.clear(rate);
    await user.type(rate, '7.250{Enter}');
    await user.tab();
    expect(saves).toBe(0);
    expect(rate).toHaveValue('7.25');
    spy.mockRestore();
  });

  test('lays out the debts, highest rate first, with when each clears', async () => {
    render(<DebtPage />);
    const table = await screen.findByRole('region', { name: /in the order extra money goes/ });
    const names = within(table).getAllByRole('row').slice(1).map((row) => row.textContent);
    expect(names[0]).toMatch(/1\.Northwind Card/);
    expect(names[1]).toMatch(/2\.Contoso Auto Loan/);
    expect(tile('Owed')).toHaveTextContent('$27,000.00');
    expect(tile('Debt-free')).not.toHaveTextContent('Never');
    expect(within(table).getByText('estimated from interest charged')).toBeInTheDocument();
  });

  test('a loan with no interest showing asks for its rate, and saving it changes the plan', async () => {
    const user = userEvent.setup();
    render(<DebtPage />);
    expect(await screen.findByRole('note')).toHaveTextContent(/Enter its rate below; until then it is counted as 0%/);
    const before = tile('Interest along the way').textContent;

    await user.type(field('Interest rate for Contoso Auto Loan'), '5.49{Enter}');
    await waitFor(async () => expect((await db.accounts.get(loan))?.aprBps).toBe(549));
    await waitFor(() => expect(tile('Interest along the way').textContent).not.toBe(before));
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  test('REGRESSION: a plan that never finishes shows the next year of interest, not fifty years of it', async () => {
    const user = userEvent.setup();
    // Just the card, with a minimum below the interest it accrues: at the minimum it never clears.
    await updateAccount(loan, { kind: 'deposit' });
    await updateAccount(card, { minimumPaymentCents: 10_000 });
    render(<DebtPage />);
    const budget = await screen.findByRole('textbox', { name: 'Monthly budget toward debt' });
    await user.clear(budget);
    await user.type(budget, '100');
    await user.tab();
    expect(await screen.findByText(/the interest keeps pace with the payments/)).toBeInTheDocument();
    expect(screen.queryByText('Interest along the way', { selector: 'p' })).not.toBeInTheDocument();
    // About $300 a month on the card: the year's interest, in the thousands.
    expect(tile('Interest in the next year').textContent).toMatch(/\$[34],\d{3}\.\d\d/);
  });

  test('what-if: more each month says how much sooner and how much less interest', async () => {
    const user = userEvent.setup();
    render(<DebtPage />);
    await user.type(await screen.findByRole('textbox', { name: 'Extra each month' }), '1000');
    expect(await screen.findByRole('status')).toHaveTextContent(/sooner, and \$[\d,]+\.\d\d less interest/);
  });

  test('switching to smallest-balance-first reorders the plan', async () => {
    const user = userEvent.setup();
    render(<DebtPage />);
    await screen.findByRole('region', { name: /in the order extra money goes/ });
    await user.click(screen.getByRole('radio', { name: 'Smallest balance first' }));
    const table = screen.getByRole('region', { name: /in the order extra money goes/ });
    expect(within(table).getAllByRole('row')[1]).toHaveTextContent(/1\.Northwind Card/); // $12k < $15k
    expect(table).toHaveTextContent(/Highest rate first would finish in/);
  });

  test('a budget below the minimums is refused, with the shortfall', async () => {
    const user = userEvent.setup();
    render(<DebtPage />);
    const budget = await screen.findByRole('textbox', { name: 'Monthly budget toward debt' });
    await user.clear(budget);
    await user.type(budget, '100');
    await user.tab();
    expect(await screen.findByRole('alert')).toHaveTextContent(/does not cover the minimums/);
  });

  test('lists lenders paid from checking that are not connected', async () => {
    render(<DebtPage />);
    const lenders = await screen.findByRole('region', { name: "Lenders you pay that aren't connected" });
    expect(lenders).toHaveTextContent(/Tailspin Bank.*\$1,000\.00 in 90 days/);
  });

  test('"Not a debt?" can be undone from Accounts', async () => {
    const user = userEvent.setup();
    render(<DebtPage />);
    await user.click(await screen.findByRole('button', { name: 'Contoso Auto Loan' }));
    await waitFor(async () => expect((await db.accounts.get(loan))).toMatchObject({ kind: 'deposit', kindSource: 'user' }));
    expect(screen.getByText(/change it back under Accounts/)).toBeInTheDocument();
  });
});

describe('App navigation — debt', () => {
  test('the Debt tab opens the planner', async () => {
    const user = userEvent.setup();
    render(<App />);
    await goTo(user, 'Plan', 'Debt payoff');
    expect(await screen.findByRole('heading', { name: 'Getting out of debt' })).toBeInTheDocument();
  });
});
