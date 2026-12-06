import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { AccountsModal } from '../../src/components/accounts/AccountsModal';
import { db } from '../support/testDb';
import { createAccount } from '../../src/db/accountRepo';
import { createTransaction } from '../../src/db/transactionRepo';
import type { Account } from '../../src/types';

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});

async function seedAccount(name = 'Checking'): Promise<Account> {
  const id = await createAccount({
    name,
    startingBalanceCents: 50_000,
    startingBalanceDate: '2026-07-01',
    createdAt: new Date().toISOString(),
  });
  return (await db.accounts.get(id))!;
}

describe('AccountsModal — accounts come from the bank', () => {
  test('no creating an account by hand: with none yet, it points to the bank and to importing a bank file; Add from bank opens bank sync', async () => {
    const user = userEvent.setup();
    const onAddFromBank = vi.fn();
    const onOpenBankSettings = vi.fn();
    render(<AccountsModal accounts={[]} onClose={vi.fn()} onAddFromBank={onAddFromBank} onOpenBankSettings={onOpenBankSettings} />);

    expect(screen.getByText(/no accounts yet\. connect your bank.* or import a file your bank's website lets you download/i)).toBeInTheDocument();
    // Where to connect is one click away, not a path to follow.
    await user.click(screen.getByRole('button', { name: 'Connect your bank' }));
    expect(onOpenBankSettings).toHaveBeenCalledOnce();
    // A bank file can make its account, so importing is offered even with none.
    expect(screen.getByRole('button', { name: 'Import history (OFX)' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /new account|create account/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/starting balance/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add from bank' }));
    expect(onAddFromBank).toHaveBeenCalledOnce();
  });

  test("a bank account's balance is the bank's: editing it offers only the name and type", async () => {
    const user = userEvent.setup();
    const id = await createAccount({
      name: 'Northwind Card', startingBalanceCents: -32_000, startingBalanceDate: '2026-07-01', simplefinId: 'ACT-9', createdAt: '',
    });
    const sent: unknown[] = [];
    const realFetch = globalThis.fetch;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).includes('rpc/updateAccount')) sent.push(JSON.parse(String(init?.body)).args[1]);
      return realFetch(input, init);
    });
    render(<AccountsModal accounts={[(await db.accounts.get(id))!]} onClose={vi.fn()} onAddFromBank={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Edit' }));

    expect(screen.queryByLabelText(/starting balance/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/balance as of/i)).not.toBeInTheDocument();
    expect(screen.getByText(/comes from your bank/i)).toBeInTheDocument();

    const name = screen.getByDisplayValue('Northwind Card');
    await user.clear(name);
    await user.type(name, 'Travel Card');
    await user.click(screen.getByRole('button', { name: 'Save account' }));
    await waitFor(() => expect(sent).toEqual([{ name: 'Travel Card' }]));
    expect(await db.accounts.get(id)).toMatchObject({ name: 'Travel Card', startingBalanceCents: -32_000, simplefinId: 'ACT-9' });
    spy.mockRestore();
  });
});

describe('AccountsModal — edit', () => {
  test('pre-fills the form and persists corrections', async () => {
    const user = userEvent.setup();
    const account = await seedAccount('Old Name');
    render(<AccountsModal accounts={[account]} onClose={vi.fn()} onAddFromBank={vi.fn()} />);

    expect(screen.getByText(/starts at/i)).toHaveTextContent('$500.00');
    await user.click(screen.getByRole('button', { name: 'Edit' }));

    const name = screen.getByDisplayValue('Old Name');
    await user.clear(name);
    await user.type(name, 'Renamed Account');
    const balance = screen.getByDisplayValue('500.00');
    await user.clear(balance);
    await user.type(balance, '750.25');
    await user.click(screen.getByRole('button', { name: 'Save account' }));

    await waitFor(async () =>
      expect((await db.accounts.get(account.id!))).toMatchObject({
        name: 'Renamed Account',
        startingBalanceCents: 75_025,
      }),
    );
  });
});

describe('AccountsModal — what kind of account', () => {
  const typeSelect = () => screen.getByRole('combobox', { name: 'Type' });

  test('REGRESSION: a type can be chosen, and handed back to the bank to decide', async () => {
    const user = userEvent.setup();
    const id = await createAccount({ name: 'Rewards Card', startingBalanceCents: -50_000, startingBalanceDate: '2026-07-01', createdAt: '' });
    const { rerender } = render(<AccountsModal accounts={[(await db.accounts.get(id))!]} onClose={vi.fn()} onAddFromBank={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(typeSelect()).toHaveValue('auto');
    expect(screen.getByText(/now: owed/i)).toBeInTheDocument();

    await user.selectOptions(typeSelect(), 'deposit');
    await user.click(screen.getByRole('button', { name: 'Save account' }));
    await waitFor(async () => expect(await db.accounts.get(id)).toMatchObject({ kind: 'deposit', kindSource: 'user' }));

    rerender(<AccountsModal accounts={[(await db.accounts.get(id))!]} onClose={vi.fn()} onAddFromBank={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(typeSelect()).toHaveValue('deposit');
    await user.selectOptions(typeSelect(), 'auto');
    await user.click(screen.getByRole('button', { name: 'Save account' }));
    await waitFor(async () => expect(await db.accounts.get(id)).toMatchObject({ kind: 'debt', kindSource: 'inferred' }));
  });

  test('REGRESSION: saving an edit without touching Type sends no type at all', async () => {
    const user = userEvent.setup();
    const id = await createAccount({ name: 'Old Card', startingBalanceCents: -50_000, startingBalanceDate: '2026-07-01', createdAt: '' });
    const sent: unknown[] = [];
    const realFetch = globalThis.fetch;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).includes('rpc/updateAccount')) sent.push(JSON.parse(String(init?.body)).args[1]);
      return realFetch(input, init);
    });
    render(<AccountsModal accounts={[(await db.accounts.get(id))!]} onClose={vi.fn()} onAddFromBank={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const name = screen.getByDisplayValue('Old Card');
    await user.clear(name);
    await user.type(name, 'Renamed Card');
    await user.click(screen.getByRole('button', { name: 'Save account' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).not.toHaveProperty('kind');
    spy.mockRestore();
  });
});

describe('AccountsModal — delete', () => {
  test('confirms with a cascade warning, then removes the account and its transactions', async () => {
    const user = userEvent.setup();
    const account = await seedAccount();
    await createTransaction({
      accountId: account.id!,
      date: '2026-07-05',
      description: 'to be cascaded',
      amountCents: -100,
      source: 'manual',
      createdAt: new Date().toISOString(),
    });

    render(<AccountsModal accounts={[account]} onClose={vi.fn()} onAddFromBank={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText(/every transaction, recurring rule/i)).toBeInTheDocument();
    expect(await db.accounts.count()).toBe(1); // not yet

    await user.click(screen.getByRole('button', { name: 'Delete account' }));
    await waitFor(async () => expect(await db.accounts.count()).toBe(0));
    expect(await db.transactions.count()).toBe(0);
  });
});
