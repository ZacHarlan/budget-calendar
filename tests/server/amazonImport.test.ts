import { beforeEach, describe, expect, test } from 'vitest';
import type { AmazonImportPreview, AmazonImportResult, AmazonShipment, ReceiptImport, ReceiptsOverview } from '../../src/types';
import { getDemoBackend, getTestBackend, resetTestBackend, type TestBackend } from '../support/backend';

let backend: TestBackend;

const DOG_FOOD = { name: 'Purina Pro Plan Adult Dog Food, Chicken & Rice, 30 lb. Bag', asin: 'B000TEST01', quantity: 1, unitPriceCents: 6_999, shippingCents: 0, discountCents: 0 };
const shipment = (fields: Partial<AmazonShipment> = {}): AmazonShipment => ({ orderId: '111-2222222-3333333', orderDate: '2026-09-02', shipDate: '2026-09-03', items: [DOG_FOOD], totalCents: 7_489, ...fields });

const post = async <T>(path: string, body: unknown, app = backend.app) => {
  const response = await app.fetch(new Request(`http://localhost${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  return { status: response.status, body: (await response.json()) as T };
};
const get = async <T>(path: string) => (await (await backend.app.fetch(new Request(`http://localhost${path}`))).json()) as T;

beforeEach(async () => {
  await resetTestBackend();
  backend = await getTestBackend();
});

describe('Amazon order history', () => {
  test('each shipment is a receipt with no picture; items are products found again by ASIN; importing again adds nothing', async () => {
    const shipments = [
      shipment(),
      // Bought again a month later, with a coupon and shipping: the same product.
      shipment({ orderId: '111-4444444-5555555', orderDate: '2026-10-04', shipDate: '2026-10-05', items: [{ ...DOG_FOOD, quantity: 2, discountCents: 500, shippingCents: 599 }], totalCents: 14_784 }),
    ];
    expect((await post<AmazonImportPreview>('/api/import/amazon/preview', { shipments })).body).toEqual({ shipments: 2, items: 2, newShipments: 2, from: '2026-09-03', to: '2026-10-05' });
    expect((await post<AmazonImportResult>('/api/import/amazon/commit', { shipments, fileName: 'Order History.csv' })).body).toEqual({ added: 2, alreadyThere: 0, items: 2, matched: 0 });

    const { receipts, products } = await get<ReceiptsOverview>('/api/receipts');
    const later = receipts.find((receipt) => receipt.date === '2026-10-05')!;
    expect(later).toMatchObject({ source: 'amazon', merchant: 'Amazon', status: 'read', totalCents: 14_784 });
    // 2 × $69.99, a $5 coupon on it, $5.99 shipping — and the rest of the charge is tax.
    expect(later.items.map(({ description, amountCents, appliesToPrevious }) => [description, amountCents, appliesToPrevious ?? false])).toEqual([
      [DOG_FOOD.name, 13_998, false],
      ['Discount', -500, true],
      ['Shipping', 599, false],
    ]);
    expect(later.taxCents).toBe(14_784 - (13_998 + 599 - 500));
    expect(later.items[0]!.product).toMatchObject({ asin: 'B000TEST01', sizeValue: 30, sizeUnit: 'lb', unitPriceCents: 6_999, confidence: 1 });
    expect(products).toEqual([expect.objectContaining({ name: DOG_FOOD.name, purchaseCount: 2, sizeValue: 30, sizeUnit: 'lb', category: 'Shopping' })]);
    // There's no picture to read again.
    expect((await backend.app.fetch(new Request(`http://localhost/api/receipts/${later.id}/image`))).status).toBe(404);

    // The same file again: nothing new, and no empty import in the list.
    expect((await post<AmazonImportPreview>('/api/import/amazon/preview', { shipments })).body.newShipments).toBe(0);
    expect((await post<AmazonImportResult>('/api/import/amazon/commit', { shipments })).body).toEqual({ added: 0, alreadyThere: 2, items: 0, matched: 0 });
    expect((await get<{ imports: ReceiptImport[] }>('/api/import/amazon')).imports).toEqual([
      expect.objectContaining({ fileName: 'Order History.csv', receipts: 2, from: '2026-09-03', to: '2026-10-05' }),
    ]);
  });

  test('a whole order (a JSON export of Your Orders) is one receipt dated when ordered, its order-wide discount a line of its own', async () => {
    const TOWELS = { name: 'Paper Towels, 6 Count', asin: 'B000TEST03', quantity: 3, unitPriceCents: 399, shippingCents: 0, discountCents: 0 };
    // $69.99 + 3 × $3.99, $5 off the order, $3 tax.
    const whole: AmazonShipment = { orderId: '111-2222222-3333333', orderDate: '2026-09-02', wholeOrder: true, items: [DOG_FOOD, TOWELS], discountCents: 500, totalCents: 7_996 };
    expect((await post<AmazonImportPreview>('/api/import/amazon/preview', { shipments: [whole] })).body).toEqual({ shipments: 1, items: 2, newShipments: 1, from: '2026-09-02', to: '2026-09-02' });
    expect((await post<AmazonImportResult>('/api/import/amazon/commit', { shipments: [whole], fileName: 'amazon-orders.json' })).body).toEqual({ added: 1, alreadyThere: 0, items: 2, matched: 0 });

    const [receipt] = (await get<ReceiptsOverview>('/api/receipts')).receipts;
    expect(receipt).toMatchObject({ source: 'amazon', date: '2026-09-02', totalCents: 7_996, subtotalCents: 8_196, taxCents: 300 });
    expect(receipt!.items.map(({ description, amountCents, appliesToPrevious }) => [description, amountCents, appliesToPrevious ?? false])).toEqual([
      [DOG_FOOD.name, 6_999, false],
      [TOWELS.name, 1_197, false],
      // Not tied to either item: the file didn't say which it was for.
      ['Discount', -500, false],
    ]);
    // The same export again adds nothing.
    expect((await post<AmazonImportResult>('/api/import/amazon/commit', { shipments: [whole] })).body).toMatchObject({ added: 0, alreadyThere: 1 });
  });

  test('REGRESSION: an order already here from one kind of file is not added again from the other (a JSON export has no ship dates)', async () => {
    // The JSON export first: Amazon's own file then has the same order's shipment.
    await post('/api/import/amazon/commit', { shipments: [{ orderId: '111-2222222-3333333', orderDate: '2026-09-02', wholeOrder: true, items: [DOG_FOOD], totalCents: 7_489 }] });
    expect((await post<AmazonImportPreview>('/api/import/amazon/preview', { shipments: [shipment()] })).body.newShipments).toBe(0);
    expect((await post<AmazonImportResult>('/api/import/amazon/commit', { shipments: [shipment()] })).body).toMatchObject({ added: 0, alreadyThere: 1 });

    // Amazon's file first: a later JSON export of the same order adds nothing — while a new order in it still does.
    const shipped = shipment({ orderId: '111-4444444-5555555', orderDate: '2026-10-04', shipDate: '2026-10-05' });
    await post('/api/import/amazon/commit', { shipments: [shipped] });
    const later = [
      { orderId: '111-4444444-5555555', orderDate: '2026-10-04', wholeOrder: true, items: [DOG_FOOD], totalCents: 7_489 },
      { orderId: '111-8888888-9999999', orderDate: '2026-10-12', wholeOrder: true, items: [DOG_FOOD], totalCents: 7_489 },
    ];
    expect((await post<AmazonImportPreview>('/api/import/amazon/preview', { shipments: later })).body.newShipments).toBe(1);
    expect((await post<AmazonImportResult>('/api/import/amazon/commit', { shipments: later })).body).toMatchObject({ added: 1, alreadyThere: 1 });
    expect((await get<ReceiptsOverview>('/api/receipts')).receipts).toHaveLength(3);
  });

  test('a shipment is matched to its card charge by the exact total; a charge split in two is not guessed', async () => {
    const card = await backend.repos.createAccount({ name: 'Northwind Card', kind: 'debt', startingBalanceCents: 0, startingBalanceDate: '2026-08-01', createdAt: '' });
    await backend.repos.bulkCreateTransactions([
      { accountId: card, date: '2026-09-05', description: 'AMAZON.COM*AB12CD3E4 AMZN.COM/BILL WA', amountCents: -7_489, source: 'simplefin', createdAt: '' },
      { accountId: card, date: '2026-09-21', description: 'AMZN MKTP US*XY98ZW7', amountCents: -2_000, source: 'simplefin', createdAt: '' },
      { accountId: card, date: '2026-09-21', description: 'AMZN MKTP US*QR45ST6', amountCents: -3_000, source: 'simplefin', createdAt: '' },
    ]);
    const split = shipment({ orderId: '111-6666666-7777777', orderDate: '2026-09-19', shipDate: '2026-09-20', items: [{ ...DOG_FOOD, asin: 'B000TEST09', unitPriceCents: 5_000 }], totalCents: 5_000 });
    expect((await post<AmazonImportResult>('/api/import/amazon/commit', { shipments: [shipment(), split] })).body.matched).toBe(1);
    const { receipts } = await get<ReceiptsOverview>('/api/receipts');
    expect(receipts.find((receipt) => receipt.totalCents === 7_489)!.transaction).toMatchObject({ amountCents: -7_489, matchSource: 'auto' });
    expect(receipts.find((receipt) => receipt.totalCents === 5_000)!.transaction).toBeUndefined();
  });

  test('undoing an import takes its receipts and their products’ purchases with it', async () => {
    await post('/api/import/amazon/commit', { shipments: [shipment()] });
    const [batch] = (await get<{ imports: ReceiptImport[] }>('/api/import/amazon')).imports;
    expect((await post<{ removed: number }>('/api/import/amazon/remove', { ids: [batch!.id] })).body).toEqual({ removed: 1 });
    expect(await get<ReceiptsOverview>('/api/receipts')).toMatchObject({ receipts: [], products: [] });
    expect((await get<{ imports: ReceiptImport[] }>('/api/import/amazon')).imports).toEqual([]);
  });

  test('only what the page sends is kept — anything else in a request is dropped — and bad values are refused', async () => {
    await post('/api/import/amazon/commit', { shipments: [{ ...shipment(), shippingAddress: '12 Elm St', items: [{ ...DOG_FOOD, paymentCard: 'Visa - 4242' }] }] });
    const { rows } = await backend.db.query<{ row: string }>('SELECT row_to_json(r)::text AS row FROM receipts r');
    for (const secret of ['Elm St', '4242', 'Visa']) expect(rows[0]!.row).not.toContain(secret);

    expect((await post('/api/import/amazon/commit', { shipments: [shipment({ orderId: 'not an id!' })] })).status).toBe(400);
    expect((await post('/api/import/amazon/commit', { shipments: [shipment({ items: [{ ...DOG_FOOD, unitPriceCents: -1 }] })] })).status).toBe(400);
    expect((await post('/api/import/amazon/commit', { shipments: [] })).status).toBe(400);
  });

  test('the demo takes no imports', async () => {
    const demo = (await getDemoBackend()).app;
    expect((await post('/api/import/amazon/preview', { shipments: [shipment()] }, demo)).status).toBe(403);
    expect((await post('/api/import/amazon/commit', { shipments: [shipment()] }, demo)).status).toBe(403);
    expect((await post('/api/import/amazon/remove', { ids: [1] }, demo)).status).toBe(403);
  }, 60_000);
});
