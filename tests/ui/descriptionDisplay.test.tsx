import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test } from 'vitest';
import { App } from '../../src/App';
import { createAccount } from '../../src/db/accountRepo';
import { bulkCreateTransactions } from '../../src/db/transactionRepo';
import { todayISO } from '../../src/services/dateUtils';
import type { Transaction } from '../../src/types';
import { db } from '../support/testDb';

const HYVEE_RAW = 'DEBIT CARD HY-VEE MAPLE GROVES 1234 MAPLE GROVES KS';

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  const accountId = await createAccount({
    name: 'My Credit Union – MAIN CHECKING ACCOUNT (0S10)',
    startingBalanceCents: 500_000,
    startingBalanceDate: todayISO(),
    createdAt: new Date().toISOString(),
  });
  const tx = (description: string, amountCents: number, source: Transaction['source']): Omit<Transaction, 'id'> => ({
    accountId, date: todayISO(), description, amountCents, source, createdAt: new Date().toISOString(),
  });
  await bulkCreateTransactions([
    tx(HYVEE_RAW, -8_421, 'simplefin'),
    tx('DEPOSIT ACH ACME CORP TYPE: PAYROLL ID: 1234567890 CO: ACME CORP', 250_000, 'simplefin'),
    tx('LOAN ADVANCE TRANSFER TO SHARE 10', 20_000, 'import'),
    // Typed by the user, shouty on purpose: must be left exactly as written.
    tx('DEBIT CARD REIMBURSE BOB', -1_500, 'manual'),
  ]);
});

describe('parsed descriptions in the calendar', () => {
  test('bank text is shown as a readable name with its meaning; typed text is untouched', async () => {
    render(<App />);
    const hyvee = await screen.findByRole('button', { name: /Hy-Vee/ });
    expect(hyvee).toHaveTextContent('Hy-Vee');
    expect(hyvee).toHaveTextContent('Maple Groves, KS');
    expect(hyvee).not.toHaveTextContent('DEBIT CARD');

    expect(screen.getByRole('button', { name: /Acme Corp/ })).toHaveTextContent('Payroll');
    // Transfer refs resolve to the user's own account name.
    expect(screen.getByRole('button', { name: /Transfer to Main Checking Account/ })).toHaveTextContent('Loan advance');
    expect(screen.getByRole('button', { name: /DEBIT CARD REIMBURSE BOB/ })).toBeInTheDocument();
  });

  test('the original bank text stays one hover away', async () => {
    render(<App />);
    const hyvee = await screen.findByRole('button', { name: /Hy-Vee/ });
    expect(hyvee.getAttribute('title')).toContain(`Bank text: ${HYVEE_RAW}`);
    expect(hyvee.getAttribute('title')).toContain('Card · Maple Groves, KS');
  });

  test('parsing is display-only: the stored description is never rewritten', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: /Hy-Vee/ }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByDisplayValue(HYVEE_RAW)).toBeInTheDocument();
    expect(within(dialog).getByText(/Shown on the calendar as/)).toHaveTextContent('Hy-Vee');
    expect((await db.transactions.toArray()).map((t) => t.description)).toContain(HYVEE_RAW);

    // Once the user starts rewording it, the hint about the bank text goes away.
    await user.type(within(dialog).getByDisplayValue(HYVEE_RAW), ' groceries');
    expect(within(dialog).queryByText(/Shown on the calendar as/)).not.toBeInTheDocument();
  });
});
