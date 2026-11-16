import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { AccountsModal } from '../../src/components/accounts/AccountsModal';
import { createAccount } from '../../src/db/accountRepo';
import { createTransaction } from '../../src/db/transactionRepo';
import type { Account } from '../../src/types';
import { db } from '../support/testDb';

const file = (rows: string) =>
  new File(
    [`OFXHEADER:100\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKACCTFROM><ACCTID>000123459876</BANKACCTFROM><BANKTRANLIST>\n${rows}\n</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`],
    'export.ofx',
    { type: 'application/x-ofx' },
  );
const row = (fitId: string, date: string, amount: string, name: string) => `<STMTTRN><DTPOSTED>${date}<TRNAMT>${amount}<FITID>${fitId}<NAME>${name}</STMTTRN>`;

let accounts: Account[];
beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  const checking = await createAccount({ name: 'Northwind Bank – CHECKING (9876)', startingBalanceCents: 500_000, startingBalanceDate: '2026-09-01', createdAt: '' });
  await createAccount({ name: 'Acme Card', kind: 'debt', startingBalanceCents: -20_000, startingBalanceDate: '2026-09-01', createdAt: '' });
  await createTransaction({ accountId: checking, date: '2026-01-11', description: 'ACME CORP PAYROLL', amountCents: 210_000, source: 'simplefin', createdAt: '' });
  accounts = (await db.accounts.toArray()) as Account[];
});

test('Accounts → Import history: pick the file, see where it goes and what is new, import', async () => {
  const user = userEvent.setup();
  render(<AccountsModal accounts={accounts} onClose={vi.fn()} onAddFromBank={vi.fn()} />);
  await user.click(screen.getByRole('button', { name: 'Import history (OFX)' }));
  await user.upload(screen.getByLabelText('OFX files'), file([row('F1', '20260105', '-42.17', 'FABRIKAM MARKET'), row('F2', '20260110', '2100.00', 'ACME CORP PAYROLL')].join('\n')));

  const into = await screen.findByRole('combobox', { name: 'Import …9876 into' });
  expect(within(into).getByRole('option', { selected: true })).toHaveTextContent('Northwind Bank – CHECKING (9876)');
  expect(screen.getByText('1 new, 1 already there')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Import 1' }));

  expect(await screen.findByText(/1 added, 1 already there/)).toBeInTheDocument();
  await waitFor(async () => expect((await db.transactions.toArray()).filter((tx) => tx.source === 'import')).toHaveLength(1));
});

test('a file that is not OFX says so', async () => {
  const user = userEvent.setup();
  render(<AccountsModal accounts={accounts} onClose={vi.fn()} onAddFromBank={vi.fn()} />);
  await user.click(screen.getByRole('button', { name: 'Import history (OFX)' }));
  await user.upload(screen.getByLabelText('OFX files'), new File(['Date,Amount\n2026-01-01,5'], 'x.ofx'));
  expect(await screen.findByRole('alert')).toHaveTextContent("isn't an OFX file");
});

test('several files at once: each previewed, imported one after another, an overlap added once', async () => {
  const user = userEvent.setup();
  render(<AccountsModal accounts={accounts} onClose={vi.fn()} onAddFromBank={vi.fn()} />);
  await user.click(screen.getByRole('button', { name: 'Import history (OFX)' }));
  await user.upload(screen.getByLabelText('OFX files'), [
    file([row('F1', '20260105', '-42.17', 'FABRIKAM MARKET'), row('F3', '20260112', '-9.99', 'STREAMY.COM')].join('\n')),
    file([row('F3', '20260112', '-9.99', 'STREAMY.COM'), row('F4', '20260201', '-15.00', 'CORNER CAFE')].join('\n')),
    new File(['not ofx'], 'notes.ofx'),
  ]);
  expect(await screen.findAllByRole('combobox', { name: 'Import …9876 into' })).toHaveLength(2);
  expect(screen.getByRole('alert')).toHaveTextContent("isn't an OFX file");
  await user.click(screen.getByRole('button', { name: 'Import 4' }));

  expect(await screen.findAllByText(/added/)).toHaveLength(2);
  await waitFor(async () => expect((await db.transactions.toArray()).filter((tx) => tx.source === 'import').map((tx) => tx.importHash).sort()).toEqual(['ofx:F1', 'ofx:F3', 'ofx:F4']));
});

test('Imported history: remove one import, or tick several and remove them together', async () => {
  const user = userEvent.setup();
  render(<AccountsModal accounts={accounts} onClose={vi.fn()} onAddFromBank={vi.fn()} />);
  await user.click(screen.getByRole('button', { name: 'Import history (OFX)' }));
  await user.upload(screen.getByLabelText('OFX files'), [file(row('F1', '20260105', '-42.17', 'FABRIKAM MARKET')), file(row('F9', '20260301', '-5.00', 'CORNER CAFE'))]);
  await user.click(await screen.findByRole('button', { name: 'Import 2' }));
  await user.click(await screen.findByRole('button', { name: 'Done' }));

  await user.click(screen.getByRole('button', { name: 'Imported history' }));
  const list = await screen.findByRole('list', { name: 'Imports' });
  expect(within(list).getAllByRole('listitem')).toHaveLength(2);
  await user.click(within(list).getAllByRole('checkbox')[0]!);
  await user.click(within(list).getAllByRole('checkbox')[1]!);
  await user.click(screen.getByRole('button', { name: 'Remove selected (2)' }));
  await user.click(await screen.findByRole('button', { name: 'Remove' }));
  expect(await screen.findByText('Removed 2 transactions.')).toBeInTheDocument();
  expect(screen.getByText('No imported history.')).toBeInTheDocument();
  expect((await db.transactions.toArray()).map((tx) => tx.source)).toEqual(['simplefin']);
});


test('with no accounts at all, a bank file makes its own account', async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  const user = userEvent.setup();
  render(<AccountsModal accounts={[]} onClose={vi.fn()} onAddFromBank={vi.fn()} />);
  await user.click(screen.getByRole('button', { name: 'Import history (OFX)' }));
  await user.upload(screen.getByLabelText('OFX files'), file([row('F1', '20260105', '-42.17', 'FABRIKAM MARKET'), row('F2', '20260110', '2100.00', 'ACME CORP PAYROLL')].join('\n')));

  const into = await screen.findByRole('combobox', { name: 'Import …9876 into' });
  // Nothing to put it in, so the new account is the choice.
  expect(within(into).getByRole('option', { selected: true })).toHaveTextContent('New account: Account (9876)');
  expect(screen.getByText('2 new, 0 already there')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Import 2' }));

  expect(await screen.findByText('New account')).toBeInTheDocument();
  expect(screen.getByText(/2 added, 0 already there/)).toBeInTheDocument();
  await waitFor(async () => expect((await db.accounts.toArray()).map((account) => account.name)).toEqual(['Account (9876)']));
});
