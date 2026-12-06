import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { writeFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { BankSyncModal } from '../../src/components/sync/BankSyncModal';
import { createAccount } from '../../src/db/accountRepo';
import { getTestBackend, simplefinUpstream, TEST_ACCESS_URL } from '../support/backend';
import { db } from '../support/testDb';

const noonUtc = (iso: string) => Date.parse(`${iso}T12:00:00Z`) / 1000;

const ACCOUNT_SET = {
  errlist: [{ code: 'con.auth', msg: 'Savings needs re-authentication' }],
  connections: [{ conn_id: 'C1', name: 'My Bank' }],
  accounts: [
    {
      id: 'ACT-1',
      name: 'Checking',
      conn_id: 'C1',
      currency: 'USD',
      balance: '900.00',
      'balance-date': noonUtc('2026-09-18'),
      transactions: [
        { id: 'T1', posted: noonUtc('2026-09-10'), amount: '-42.10', description: 'COFFEE' },
        { id: 'T2', posted: 0, amount: '-1.00', description: 'PENDING', pending: true },
      ],
    },
    { id: 'ACT-2', name: 'Savings', conn_id: 'C1', balance: '5000.00', 'balance-date': noonUtc('2026-09-18'), transactions: [] },
  ],
};

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  simplefinUpstream.handler = async () => Response.json(ACCOUNT_SET);
  writeFileSync((await getTestBackend()).envPath, `SIMPLEFIN_ACCESS_URL=${TEST_ACCESS_URL}\n`);
});

describe('BankSyncModal', () => {
  test('opening the modal never contacts the bank (SimpleFIN has a daily request budget)', async () => {
    render(<BankSyncModal accounts={[]} onClose={vi.fn()} />);
    await screen.findByRole('button', { name: 'Fetch from bank' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(simplefinUpstream.calls).toHaveLength(0);
  });

  test('fetch → choose per-account targets → sync → summary with bank warnings', async () => {
    const user = userEvent.setup();
    const existingId = await createAccount({
      name: 'Rainy Day', startingBalanceCents: 0, startingBalanceDate: '2026-09-01', createdAt: new Date().toISOString(),
    });
    render(<BankSyncModal accounts={await db.accounts.toArray()} onClose={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'Fetch from bank' }));
    const checking = await screen.findByRole('combobox', { name: 'Sync My Bank – Checking into' });
    expect(checking).toHaveValue('create');
    // A bank account not seen before is marked New and is added unless told otherwise.
    expect(screen.getAllByText('New')).toHaveLength(2);
    expect(screen.getAllByRole('option', { name: 'Add as a new account' })).toHaveLength(2);
    expect(screen.getByText('Savings needs re-authentication')).toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Sync My Bank – Savings into' }), `link:${existingId}`);
    await user.click(screen.getByRole('button', { name: 'Sync' }));

    expect(await screen.findByText(/1 imported, 0 duplicates skipped, 1 pending ignored/)).toBeInTheDocument();
    expect(simplefinUpstream.calls).toHaveLength(1);

    await waitFor(async () => expect(await db.accounts.count()).toBe(2));
    expect(await db.accounts.get(existingId)).toMatchObject({ simplefinId: 'ACT-2', startingBalanceCents: 500_000 });
    expect(await db.transactions.toArray()).toMatchObject([{ description: 'COFFEE', amountCents: -4210, source: 'simplefin' }]);
  });

  test('a bank account’s name is shown whole, on its own line above its picker', async () => {
    // Beside the picker the name was squeezed to a few letters — the picker is
    // as wide as its longest option — so nobody could tell the rows apart.
    const user = userEvent.setup();
    await createAccount({
      name: 'A Rather Long Account Name For Holiday Saving', startingBalanceCents: 0, startingBalanceDate: '2026-09-01',
      createdAt: new Date().toISOString(),
    });
    render(<BankSyncModal accounts={await db.accounts.toArray()} onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Fetch from bank' }));

    const picker = await screen.findByRole('combobox', { name: 'Sync My Bank – Checking into' });
    const name = screen.getByText('My Bank – Checking');
    expect(name).not.toHaveClass('truncate');
    const row = name.closest('li')!;
    expect(row).toHaveClass('flex-col');
    expect(row).toContainElement(picker);
    expect(picker).not.toHaveClass('!w-auto');
  });

  test('shows the last sync run when reopened', async () => {
    const { bankSync } = await getTestBackend();
    await bankSync.fetchPreview(new URLSearchParams());
    await bankSync.syncFetched({ 'ACT-1': { kind: 'create' }, 'ACT-2': { kind: 'skip' } });
    render(<BankSyncModal accounts={[]} onClose={vi.fn()} />);
    expect(await screen.findByText(/Last sync: .* — 1 new transaction$/)).toBeInTheDocument();
  });

  test('when the bank isn’t connected, says where to connect it', async () => {
    const user = userEvent.setup();
    writeFileSync((await getTestBackend()).envPath, '');
    render(<BankSyncModal accounts={[]} onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Fetch from bank' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Connect it in Settings › Bank/);
  });
});

describe('BankSyncModal — categorizing after the sync', () => {
  test('the sync finishes at once; categorizing runs in the background and then says what it did', async () => {
    const { fakeAi } = await import('../support/backend');
    let release: () => void = () => undefined;
    fakeAi.client = {
      model: 'anthropic.claude-opus-5',
      async callTool(request) {
        await new Promise<void>((resolve) => (release = resolve)); // the model takes its time
        const items = JSON.parse(request.user.slice(request.user.indexOf('['))) as { key: string }[];
        return {
          data: request.schema.parse({ items: items.map(({ key }) => ({ key, merchant: 'Corner Cafe', category: 'Coffee', confidence: 0.9 })) }),
          usage: { inputTokens: 1, outputTokens: 1, requests: 1 },
        };
      },
    };
    const user = userEvent.setup();
    render(<BankSyncModal accounts={[]} onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Fetch from bank' }));
    await screen.findByRole('combobox', { name: 'Sync My Bank – Checking into' });
    await user.click(screen.getByRole('button', { name: 'Sync' }));

    // Done syncing while the model is still thinking.
    expect(await screen.findByText(/1 imported/)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/Categorizing the new transactions in the background/);

    release();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/Categorized 1 new kinds/), { timeout: 5_000 });
  });
});
