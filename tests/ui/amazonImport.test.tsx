import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test } from 'vitest';
import { ReceiptsPage } from '../../src/components/receipts/ReceiptsPage';
import { db } from '../support/testDb';

// Invented orders in Amazon's newer layout, with the columns the page must never read.
const HEADER = 'Order ID,Order Date,Currency,Unit Price,Total Amount,ASIN,Original Quantity,Payment Method Type,Order Status,Ship Date,Shipping Address,Product Name';
const CSV = [
  HEADER,
  '111-2222222-3333333,2026-09-02T18:22:31Z,USD,69.99,74.89,B000TEST01,1,Visa - 4242,Closed,2026-09-03T08:00:00Z,"12 Elm St, Maple Groves, KS","Purina Pro Plan Adult Dog Food, 30 lb. Bag"',
  '111-4444444-5555555,2026-10-04T10:00:00Z,USD,69.99,74.89,B000TEST01,1,Visa - 4242,Closed,2026-10-05T08:00:00Z,"12 Elm St, Maple Groves, KS","Purina Pro Plan Adult Dog Food, 30 lb. Bag"',
  '111-9999999-0000000,2026-10-06T10:00:00Z,USD,5.00,5.35,B000TEST02,1,Visa - 4242,Cancelled,,"12 Elm St, Maple Groves, KS",Something Cancelled',
].join('\n');

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});

describe('Receipts › Import Amazon orders', () => {
  test('pick the file, see what it holds, import: shipments become receipts, the product bought twice is one product; Undo removes them', async () => {
    const user = userEvent.setup();
    render(<ReceiptsPage />);
    await user.click(await screen.findByRole('button', { name: 'Import Amazon orders' }));
    const panel = screen.getByRole('region', { name: 'Import Amazon orders' });
    await user.upload(within(panel).getByLabelText('Amazon order history file'), new File([CSV], 'Order History.csv', { type: 'text/csv' }));

    expect(await within(panel).findByRole('status')).toHaveTextContent(/Order History\.csv: 2 shipments \(2 items\) from .* — all new\./);
    expect(within(panel).getByText(/Skipped: 1 cancelled item\./)).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Import 2' }));
    expect(await within(panel).findByText(/Added 2 shipments \(2 items\); 0 matched to card charges\./)).toBeInTheDocument();

    const receipts = await screen.findByRole('list', { name: 'Receipts' });
    await waitFor(() => expect(within(receipts).getAllByText('Amazon')).toHaveLength(2 * 2));
    expect(within(receipts).getByText(/order 111-2222222-3333333/)).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Bought more than once' })).getByText(/Purina Pro Plan Adult Dog Food, 30 lb\. Bag · 30 lb/)).toBeInTheDocument();
    // Nothing from the columns the page never reads.
    expect(document.body.textContent).not.toMatch(/Elm St|4242|Something Cancelled/);

    const imports = within(panel).getByRole('list', { name: 'Amazon imports' });
    await user.click(within(imports).getByRole('button', { name: 'Undo the import of Order History.csv' }));
    await user.click(within(imports).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText(/No receipts yet/)).toBeInTheDocument();
  });

  test('a JSON export of Your Orders works the same way: one receipt per order, nothing from its addresses', async () => {
    const item = { title: 'Purina Pro Plan Adult Dog Food, 30 lb. Bag', asin: 'B000TEST01', quantity: 1, price: 69.99, discount: 0 };
    const recipient = { recipientName: 'Pat Example', recipientStreet: '12 ELM ST', recipientCityPostal: 'MAPLE GROVES, KS 66000', recipientCountry: 'United States' };
    const orders = JSON.stringify([
      { orderId: '112-1111111-1111111', orderDate: '2026-09-02', totalAmount: 74.89, currency: 'USD', orderStatus: 'Delivered September 3', items: [item], promotions: [], ...recipient },
      { orderId: '112-2222222-2222222', orderDate: '2026-10-04', totalAmount: 74.89, currency: 'USD', orderStatus: '', items: [item], promotions: [], ...recipient },
      { orderId: '112-3333333-3333333', orderDate: '2026-10-06', totalAmount: 5.35, currency: 'USD', orderStatus: 'Cancelled', items: [{ ...item, title: 'Something Cancelled' }], ...recipient },
    ]);
    const user = userEvent.setup();
    render(<ReceiptsPage />);
    await user.click(await screen.findByRole('button', { name: 'Import Amazon orders' }));
    const panel = screen.getByRole('region', { name: 'Import Amazon orders' });
    const input = within(panel).getByLabelText('Amazon order history file');
    expect(input.getAttribute('accept')).toMatch(/\.csv.*\.json/);
    await user.upload(input, new File([orders], 'amazon-orders.json', { type: 'application/json' }));

    expect(await within(panel).findByRole('status')).toHaveTextContent(/amazon-orders\.json: 2 orders \(2 items\) from .* — all new\./);
    expect(within(panel).getByText(/Skipped: 1 cancelled item\./)).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Import 2' }));
    expect(await within(panel).findByText(/Added 2 orders \(2 items\); 0 matched to card charges\./)).toBeInTheDocument();
    await within(screen.getByRole('list', { name: 'Bought more than once' })).findByText(/Purina Pro Plan Adult Dog Food, 30 lb\. Bag/);
    expect(document.body.textContent).not.toMatch(/Pat Example|ELM ST|MAPLE GROVES|Something Cancelled/i);
  });

  test('a file that isn’t Amazon’s order history is refused plainly', async () => {
    const user = userEvent.setup();
    render(<ReceiptsPage />);
    await user.click(await screen.findByRole('button', { name: 'Import Amazon orders' }));
    const panel = screen.getByRole('region', { name: 'Import Amazon orders' });
    await user.upload(within(panel).getByLabelText('Amazon order history file'), new File(['Date,Description,Amount\n2026-10-05,Coffee,-4.00\n'], 'bank.csv', { type: 'text/csv' }));
    expect(await within(panel).findByRole('alert')).toHaveTextContent("That isn't Amazon's order history");
  });
});
