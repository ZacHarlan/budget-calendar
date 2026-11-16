import { beforeEach, describe, expect, test } from 'vitest';
import type { AiClient } from '../../server/ai/client';
import type { Product, ReceiptsOverview } from '../../src/types';
import { fakeAi, getTestBackend, resetTestBackend, type TestBackend } from '../support/backend';

/** A "JPEG": the JPEG signature, then a label that says which reading the model gives it. */
const jpeg = (label: string) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...Buffer.from(label)]);

const nothing = { brand: null, variant: null, size_value: null, size_unit: null, pack_count: null, code: null, item_number: null, unit_price: null, unit_price_unit: null };
const product = (fields: Record<string, unknown>) => ({ ...nothing, confidence: 0.9, ...fields });
const line = (description: string, amount: string, category: string, what: Record<string, unknown> | null, extra: Record<string, unknown> = {}) => ({
  description,
  quantity: null,
  amount,
  category,
  applies_to_previous: null,
  product: what,
  ...extra,
});
const reading = (merchant: string, date: string, items: unknown[]) => ({ is_receipt: true, merchant, date, total: '1.00', subtotal: null, tax: null, tip: null, items, confidence: 0.9 });

const PRO_PLAN = { name: 'Pro Plan Chicken & Rice Adult Dog Food', brand: 'Purina', size_value: 30, size_unit: 'lb' };

let backend: TestBackend;
let reads = 0;
const readings = new Map<string, unknown>();
const model: AiClient = {
  model: 'anthropic.claude-opus-5-5',
  callTool: async (request) => {
    reads += 1;
    const label = Buffer.from(request.images![0]!.data, 'base64').subarray(4).toString();
    return { data: readings.get(label) as never, usage: { inputTokens: 10, outputTokens: 5, requests: 1 } };
  },
};

const call = (path: string, body?: unknown) =>
  backend.app.fetch(new Request(`http://localhost${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
const overview = async () => (await (await call('/api/receipts')).json()) as ReceiptsOverview;
async function add(label: string, answer: unknown): Promise<number> {
  readings.set(label, answer);
  await call('/api/receipts/upload', { pictures: [{ name: `${label}.jpg`, jpeg: Buffer.from(jpeg(label)).toString('base64') }] });
  await backend.receipts.whenIdle();
  return (await overview()).receipts.find((receipt) => receipt.sourceFile === `${label}.jpg`)!.id;
}
const productNamed = (products: Product[], name: string) => products.find((each) => each.name === name);

beforeEach(async () => {
  await resetTestBackend();
  backend = await getTestBackend();
  fakeAi.client = model;
  reads = 0;
  readings.clear();
});

describe('products from receipts', () => {
  test('an abbreviated line becomes a product with what the receipt supports; made-up or personal numbers are dropped', async () => {
    await add(
      'pet-store',
      reading('Fabrikam Pet & Feed', '2026-09-02', [
        line('PUR PRO PLN CHKN 30LB', '69.99', 'Pets', product({ ...PRO_PLAN, code: '036000291452' })),
        line('COUPON', '-5.00', 'Pets', null, { applies_to_previous: true }),
        // A card-length "code" and a phone-length "item number" are not product numbers.
        line('CHKN BRST', '8.12', 'Groceries', product({ name: 'Chicken Breast', code: '4111111111111111', item_number: '5551234567', unit_price: '3.49', unit_price_unit: 'lb', confidence: 0.7 })),
        // A barcode with the wrong check digit, and a unit the app doesn't know.
        line('TREATS', '4.99', 'Pets', product({ name: 'Dog Treats', code: '036000291453', size_value: 2, size_unit: 'bushel' })),
        line('BAG FEE', '0.10', 'Other', null),
      ]),
    );
    const { receipts, products } = await overview();
    const items = receipts[0]!.items;
    expect(items[0]!.product).toEqual({ name: PRO_PLAN.name, brand: 'Purina', sizeValue: 30, sizeUnit: 'lb', gtin: '00036000291452', confidence: 0.9 });
    expect(items[1]).toMatchObject({ amountCents: -500, appliesToPrevious: true });
    expect(items[1]!.product).toBeUndefined();
    expect(items[2]!.product).toEqual({ name: 'Chicken Breast', unitPriceCents: 349, unitPriceUnit: 'lb', confidence: 0.7 });
    expect(items[3]!.product).toEqual({ name: 'Dog Treats', confidence: 0.9 });
    expect(items[4]!.product).toBeUndefined();
    // Every product line is linked; the coupon and the bag fee are not products.
    expect(items.map((item) => item.productId !== undefined)).toEqual([true, false, true, true, false]);
    expect(products.map((each) => [each.name, each.purchaseCount])).toEqual(
      expect.arrayContaining([
        [PRO_PLAN.name, 1],
        ['Chicken Breast', 1],
        ['Dog Treats', 1],
      ]),
    );
    expect(products).toHaveLength(3);
  });

  test('the same product on two receipts is one product with two purchases: by barcode, or by brand + name + size', async () => {
    await add('first', reading('Fabrikam Pet & Feed', '2026-09-02', [line('PUR PRO PLN CHKN 30LB', '69.99', 'Pets', product({ ...PRO_PLAN, code: '036000291452' })), line('CHKN BRST', '8.12', 'Groceries', product({ name: 'Chicken Breast' }))]));
    await add(
      'second',
      reading('Contoso Supercenter', '2026-10-14', [
        // Read differently, but the same barcode.
        line('PRO PLAN ADLT CHKN', '67.49', 'Pets', product({ name: 'Purina Pro Plan Adult Chicken', brand: 'Purina', size_value: 30, size_unit: 'lb', code: '0 36000 29145 2' })),
        // No barcode: the same words (in another order) are the same product.
        line('BREAST CHICKEN', '9.30', 'Groceries', product({ name: 'breast, chicken' })),
        // Same name and size, a different barcode: a different product.
        line('PRO PLAN CHKN 30LB', '71.00', 'Pets', product({ ...PRO_PLAN, code: '4006381333931' })),
      ]),
    );
    const { products } = await overview();
    expect(productNamed(products, PRO_PLAN.name)).toMatchObject({ purchaseCount: 2, gtin: '00036000291452', lastBought: '2026-10-14' });
    expect(productNamed(products, 'Chicken Breast')).toMatchObject({ purchaseCount: 2 });
    expect(products).toHaveLength(3);
    expect(reads).toBe(2);
  });

  test('the user’s corrections outrank the model: a rename and a split survive a re-read; a merge decides later receipts', async () => {
    const first = await add('first', reading('Fabrikam Pet & Feed', '2026-09-02', [line('PUR PRO PLN CHKN 30LB', '69.99', 'Pets', product(PRO_PLAN)), line('CHKN BRST', '8.12', 'Groceries', product({ name: 'Chicken Breast' }))]));
    const second = await add('second', reading('Fabrikam Pet & Feed', '2026-09-20', [line('CHKN BRST', '7.50', 'Groceries', product({ name: 'Chicken Breast' }))]));
    let { products, receipts } = await overview();
    const proPlan = productNamed(products, PRO_PLAN.name)!;

    // Rename: kept through a re-reading of the receipt that made it.
    expect((await call(`/api/products/${proPlan.id}`, { name: 'Dog food', brand: 'Purina', sizeValue: 30, sizeUnit: 'lb' })).status).toBe(200);
    await call(`/api/receipts/${first}/retry`, {});
    ({ products, receipts } = await overview());
    expect(products.find((each) => each.id === proPlan.id)).toMatchObject({ name: 'Dog food', editedByUser: true, purchaseCount: 1 });
    expect(receipts.find((receipt) => receipt.id === first)!.items[0]!.productId).toBe(proPlan.id);

    // Split: the second receipt's chicken isn't the same chicken — and stays split when read again.
    const chicken = productNamed(products, 'Chicken Breast')!;
    expect(chicken.purchaseCount).toBe(2);
    const { productId: own } = (await (await call(`/api/receipts/${second}/lines/0/split`, {})).json()) as { productId: number };
    await call(`/api/receipts/${second}/retry`, {});
    ({ products, receipts } = await overview());
    expect(receipts.find((receipt) => receipt.id === second)!.items[0]!.productId).toBe(own);
    expect(products.find((each) => each.id === chicken.id)!.purchaseCount).toBe(1);

    // Merge: "same product as" — and a later receipt read the first way joins the merged product.
    expect((await call(`/api/products/${own}/merge`, { into: chicken.id })).status).toBe(200);
    await add('third', reading('Fabrikam Pet & Feed', '2026-10-01', [line('CHKN BRST', '8.00', 'Groceries', product({ name: 'Chicken Breast' }))]));
    ({ products } = await overview());
    expect(products.find((each) => each.id === chicken.id)).toMatchObject({ purchaseCount: 3, editedByUser: true });
    expect(products.some((each) => each.id === own)).toBe(false);
  });

  test('older receipts gain products only on an explicit Read again; looking never calls the model', async () => {
    const { rows } = await backend.db.query<{ id: number }>(
      `INSERT INTO receipts (source_file, source_size, source_mtime_ms, content_hash, image, status, merchant, receipt_date, total_cents, items, confidence)
       VALUES ('old.jpg', 4, 0, 'old-hash', $1, 'read', 'Fabrikam Pet & Feed', '2026-08-01', 6999, $2::text::jsonb, 0.9) RETURNING id`,
      [jpeg('old'), JSON.stringify([{ description: 'PUR PRO PLN CHKN 30LB', amountCents: 6_999, category: 'Pets' }])],
    );
    readings.set('old', reading('Fabrikam Pet & Feed', '2026-08-01', [line('PUR PRO PLN CHKN 30LB', '69.99', 'Pets', product(PRO_PLAN))]));
    expect((await overview()).products).toEqual([]);
    expect(reads).toBe(0);
    await call(`/api/receipts/${rows[0]!.id}/retry`, {});
    expect(reads).toBe(1);
    expect((await overview()).products.map((each) => each.name)).toEqual([PRO_PLAN.name]);
  });

  test('corrections are checked: a name is needed, units are known ones, and missing products say so', async () => {
    await add('first', reading('Fabrikam Pet & Feed', '2026-09-02', [line('A', '1.00', 'Other', product({ name: 'Thing A' })), line('B', '2.00', 'Other', product({ name: 'Thing B' })), line('FEE', '0.10', 'Other', null)]));
    const { products, receipts } = await overview();
    const [a, b] = [productNamed(products, 'Thing A')!, productNamed(products, 'Thing B')!];
    expect((await call(`/api/products/${a.id}`, { name: '  ' })).status).toBe(400);
    expect((await call(`/api/products/${a.id}`, { name: 'Thing', sizeValue: 2, sizeUnit: 'bushel' })).status).toBe(400);
    expect((await call('/api/products/999999', { name: 'Thing' })).status).toBe(404);
    expect((await call(`/api/products/${a.id}/merge`, { into: a.id })).status).toBe(400);
    expect((await call(`/api/products/${a.id}/merge`, { into: 999999 })).status).toBe(404);
    expect((await call(`/api/receipts/${receipts[0]!.id}/lines/2/split`, {})).status).toBe(404);
    expect((await call(`/api/products/${b.id}`, { name: 'Thing B', sizeValue: 12, sizeUnit: 'fl oz', packCount: 6, brand: '' })).status).toBe(200);
    expect(productNamed((await overview()).products, 'Thing B')).toMatchObject({ sizeValue: 12, sizeUnit: 'fl oz', packCount: 6, editedByUser: true });
    expect(productNamed((await overview()).products, 'Thing B')!.brand).toBeUndefined();
  });
});
