import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { TransactionModal } from '../../src/components/transactions/TransactionModal';
import { db } from '../support/testDb';
import { createAccount } from '../../src/db/accountRepo';
import { createTransaction } from '../../src/db/transactionRepo';
import type { Account, Transaction } from '../../src/types';

let account: Account;

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  const id = await createAccount({
    name: 'Checking',
    startingBalanceCents: 100_000,
    startingBalanceDate: '2026-07-01',
    createdAt: new Date().toISOString(),
  });
  account = { id, name: 'Checking', startingBalanceCents: 100_000, startingBalanceDate: '2026-07-01', createdAt: '' };
});

describe('TransactionModal — add', () => {
  test('creates a debit with the pre-filled date and chosen fields', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <TransactionModal
        mode={{ kind: 'add', date: '2026-07-10' }}
        accounts={[account]}
        defaultAccountId={account.id}
        onClose={onClose}
      />,
    );

    expect(screen.getByLabelText(/date/i)).toHaveValue('2026-07-10');
    // Category is chosen from the canonical list — the same one the AI uses — not typed free-form.
    const categoryPicker = screen.getByLabelText(/category/i);
    expect(categoryPicker.tagName).toBe('SELECT');
    expect(within(categoryPicker).getByRole('option', { name: 'Groceries' })).toBeInTheDocument();
    expect(within(categoryPicker).getByRole('option', { name: '— none —' })).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText(/electric bill/i), 'Water bill');
    await user.type(screen.getByPlaceholderText('0.00'), '45.50');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const rows = await db.transactions.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      date: '2026-07-10',
      description: 'Water bill',
      amountCents: -4550, // debit is negative
      accountId: account.id,
      source: 'manual',
    });
  });

  test('credit type stores a positive amount', async () => {
    const user = userEvent.setup();
    render(
      <TransactionModal
        mode={{ kind: 'add', date: '2026-07-10' }}
        accounts={[account]}
        defaultAccountId={account.id}
        onClose={vi.fn()}
      />,
    );
    await user.type(screen.getByPlaceholderText(/electric bill/i), 'Refund');
    await user.type(screen.getByPlaceholderText('0.00'), '20');
    await user.click(screen.getByRole('radio', { name: 'Money in' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(async () => expect(await db.transactions.count()).toBe(1));
    expect((await db.transactions.toArray())[0]?.amountCents).toBe(2000);
  });

  test('rejects an empty description and a zero amount', async () => {
    const user = userEvent.setup();
    render(
      <TransactionModal
        mode={{ kind: 'add', date: '2026-07-10' }}
        accounts={[account]}
        defaultAccountId={account.id}
        onClose={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/enter a description/i)).toBeInTheDocument();

    await user.type(screen.getByPlaceholderText(/electric bill/i), 'Something');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/amount greater than zero/i)).toBeInTheDocument();
    expect(await db.transactions.count()).toBe(0);
  });
});

describe('TransactionModal — edit and delete', () => {
  let existing: Transaction;

  beforeEach(async () => {
    const id = await createTransaction({
      accountId: account.id!,
      date: '2026-07-05',
      description: 'Groceries',
      amountCents: -8431,
      source: 'manual',
      createdAt: new Date().toISOString(),
    });
    existing = (await db.transactions.get(id))!;
  });

  test('pre-fills fields and saves changes', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<TransactionModal mode={{ kind: 'edit', transaction: existing }} accounts={[account]} onClose={onClose} />);

    const description = screen.getByDisplayValue('Groceries');
    await user.clear(description);
    await user.type(description, 'Grocery Mart');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect((await db.transactions.get(existing.id!))?.description).toBe('Grocery Mart');
  });

  test('delete requires confirmation, then removes the row', async () => {
    const user = userEvent.setup();
    render(<TransactionModal mode={{ kind: 'edit', transaction: existing }} accounts={[account]} onClose={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'Delete…' }));
    expect(await screen.findByText(/cannot be undone/i)).toBeInTheDocument();
    expect(await db.transactions.count()).toBe(1); // not deleted yet

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(async () => expect(await db.transactions.count()).toBe(0));
  });
});
