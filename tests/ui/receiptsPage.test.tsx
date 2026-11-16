import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { AiClient } from '../../server/ai/client';
import { App } from '../../src/App';
import { ReceiptsPage } from '../../src/components/receipts/ReceiptsPage';
import { createAccount } from '../../src/db/accountRepo';
import { createTransaction } from '../../src/db/transactionRepo';
import { addDaysISO, todayISO } from '../../src/services/dateUtils';
import { fakeAi, receiptsInbox } from '../support/backend';
import { db } from '../support/testDb';
import { goTo } from '../support/navigate';

// jsdom has no canvas: the page's JPEG-making is stood in for (it is tested in src/services/__tests__/receiptPictures.test.ts).
vi.mock('../../src/services/receiptPictures', async (original) => ({
  ...(await original<typeof import('../../src/services/receiptPictures')>()),
  toReceiptJpeg: async (file: File) => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), file.name], { type: 'image/jpeg' }),
}));

const today = todayISO();
const bought = addDaysISO(today, -3);

const model: AiClient = {
  model: 'anthropic.claude-opus-5-5',
  callTool: async () => ({
    data: {
      is_receipt: true,
      merchant: 'Fabrikam Market',
      date: bought,
      total: '42.17',
      subtotal: '39.50',
      tax: '2.67',
      tip: null,
      items: [
        { description: 'Whole milk', quantity: 2, amount: '7.98', category: 'Groceries' },
        { description: 'Paper towels', quantity: 1, amount: '31.52', category: 'Home & Garden' },
      ],
      confidence: 0.95,
    } as never,
    usage: { inputTokens: 1, outputTokens: 1, requests: 1 },
  }),
};

let charge: number;
beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  mkdirSync(receiptsInbox.dir, { recursive: true });
  fakeAi.client = model;
  const checking = await createAccount({ name: 'Checking', startingBalanceCents: 300_000, startingBalanceDate: addDaysISO(today, -30), createdAt: '' });
  charge = await createTransaction({ accountId: checking, date: addDaysISO(bought, 1), description: 'FABRIKAM MARKET', amountCents: -4_217, source: 'simplefin', createdAt: '' });
  await createTransaction({ accountId: checking, date: addDaysISO(bought, 2), description: 'NORTHWIND CAFE', amountCents: -1_250, source: 'simplefin', createdAt: '' });
});

describe('ReceiptsPage', () => {
  test('Check folder now reads a new receipt: store, total, the match, and what was bought by item category', async () => {
    writeFileSync(join(receiptsInbox.dir, 'IMG_0001.HEIC'), 'photo');
    const user = userEvent.setup();
    render(<ReceiptsPage />);
    expect(await screen.findByText(/No receipts yet/)).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Check folder now' }));

    const list = await screen.findByRole('list', { name: 'Receipts' });
    expect(within(list).getByText('Fabrikam Market')).toBeInTheDocument();
    expect(within(list).getByText('$42.17')).toBeInTheDocument();
    expect(within(list).getByText(/Matches FABRIKAM MARKET/)).toBeInTheDocument();

    const byCategory = screen.getByRole('list', { name: 'By item category' });
    expect(within(byCategory).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringContaining('Home & Garden'),
      expect.stringContaining('Groceries'),
    ]);

    await user.click(within(list).getByRole('button', { name: 'Items' }));
    expect(within(list).getByText('Whole milk')).toBeInTheDocument();
    expect(within(list).getByText('Tax')).toBeInTheDocument();
  });

  test('the match can be changed by hand, or the receipt removed from the list', async () => {
    writeFileSync(join(receiptsInbox.dir, 'r.jpg'), 'photo');
    const user = userEvent.setup();
    render(<ReceiptsPage />);
    await user.click(await screen.findByRole('button', { name: 'Check folder now' }));
    await user.click(await screen.findByRole('button', { name: 'Change match' }));
    const select = await screen.findByRole('combobox', { name: 'Bank charge for Fabrikam Market' });
    expect(select).toHaveValue(String(charge));
    await user.selectOptions(select, '');
    expect(await screen.findByText('Not matched to a bank charge yet')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Remove Fabrikam Market from the list' }));
    expect(await screen.findByText(/No receipts yet/)).toBeInTheDocument();
  });

  // Windows can't make a folder unreadable by its mode (and the receipts folder is Mac-only).
  test.skipIf(process.platform === 'win32')('when macOS will not let the app read iCloud Drive, it says how to allow it', async () => {
    rmSync(receiptsInbox.dir, { recursive: true, force: true });
    const parent = join(receiptsInbox.dir, '..');
    chmodSync(parent, 0o100);
    try {
      const user = userEvent.setup();
      render(<ReceiptsPage />);
      await user.click(await screen.findByRole('button', { name: 'Check folder now' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Full Disk Access');
    } finally {
      chmodSync(parent, 0o755);
      mkdirSync(receiptsInbox.dir, { recursive: true });
    }
  });

  test('the Receipts tab is in the header', async () => {
    const user = userEvent.setup();
    render(<App />);
    await goTo(user, 'Reports', 'Receipts');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Receipts' })).toBeInTheDocument());
  });

  test('Add receipts: pictures from this computer (any system) are added and read; dropping them on the page works too', async () => {
    const user = userEvent.setup();
    render(<ReceiptsPage />);
    // (The picker only offers pictures; what a PDF says is tested with the page's picture code.)
    await user.upload(await screen.findByLabelText('Receipt pictures'), new File(['photo one'], 'IMG_0101.HEIC'));
    expect(await screen.findByRole('status')).toHaveTextContent('1 added — reading now.');
    // Looked at again until it is read.
    expect(await screen.findByText('Fabrikam Market', {}, { timeout: 10_000 })).toBeInTheDocument();

    fireEvent.drop(screen.getByRole('main'), { dataTransfer: { files: [new File(['photo two'], 'IMG_0102.jpg', { type: 'image/jpeg' })], types: ['Files'] } });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('1 added — reading now.'));
  }, 30_000);
});

describe('ReceiptsPage — products', () => {
  const nothing = { brand: null, variant: null, size_value: null, size_unit: null, pack_count: null, code: null, item_number: null, unit_price: null, unit_price_unit: null };
  const productModel: AiClient = {
    model: 'anthropic.claude-opus-5-5',
    callTool: async () => ({
      data: {
        is_receipt: true,
        merchant: 'Fabrikam Pet & Feed',
        date: bought,
        total: '69.99',
        subtotal: null,
        tax: null,
        tip: null,
        items: [
          {
            description: 'PUR PRO PLN CHKN 30LB',
            quantity: null,
            amount: '69.99',
            category: 'Pets',
            applies_to_previous: null,
            product: { ...nothing, name: 'Pro Plan Chicken & Rice Adult Dog Food', brand: 'Purina', size_value: 30, size_unit: 'lb', confidence: 0.9 },
          },
        ],
        confidence: 0.95,
      } as never,
      usage: { inputTokens: 1, outputTokens: 1, requests: 1 },
    }),
  };

  test('each line shows the product it is; the same product on two receipts is listed as bought twice; Edit renames it', async () => {
    fakeAi.client = productModel;
    const user = userEvent.setup();
    render(<ReceiptsPage />);
    await user.upload(await screen.findByLabelText('Receipt pictures'), [new File(['one'], 'IMG_0201.jpg', { type: 'image/jpeg' }), new File(['two'], 'IMG_0202.jpg', { type: 'image/jpeg' })]);
    const repeated = await screen.findByRole('list', { name: 'Bought more than once' }, { timeout: 10_000 });
    expect(within(repeated).getByText('Pro Plan Chicken & Rice Adult Dog Food · Purina · 30 lb')).toBeInTheDocument();
    expect(within(repeated).getByText(/×2/)).toBeInTheDocument();

    const list = screen.getByRole('list', { name: 'Receipts' });
    await user.click(within(list).getAllByRole('button', { name: 'Items' })[0]!);
    expect(within(list).getByText(/30 lb · bought 2 times/)).toBeInTheDocument();
    await user.click(within(list).getByRole('button', { name: 'Edit the product for PUR PRO PLN CHKN 30LB' }));
    const editor = within(list).getByRole('group', { name: 'Edit Pro Plan Chicken & Rice Adult Dog Food' });
    await user.clear(within(editor).getByLabelText('Name'));
    await user.type(within(editor).getByLabelText('Name'), 'Dog food');
    await user.click(within(editor).getByRole('button', { name: 'Save' }));
    expect(await within(screen.getByRole('list', { name: 'Bought more than once' })).findByText('Dog food · Purina · 30 lb')).toBeInTheDocument();
  }, 30_000);

  test('a receipt read before products were recognised offers Read again', async () => {
    writeFileSync(join(receiptsInbox.dir, 'old.jpg'), 'photo');
    const user = userEvent.setup();
    render(<ReceiptsPage />);
    await user.click(await screen.findByRole('button', { name: 'Check folder now' }));
    const list = await screen.findByRole('list', { name: 'Receipts' });
    await user.click(within(list).getByRole('button', { name: 'Items' }));
    expect(within(list).getByText(/read before the app recognised products/)).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: 'Read again' })).toBeInTheDocument();
  });
});
