import { beforeEach, describe, expect, test } from 'vitest';
import type { ProductSearch } from '../../server/shopLocal/webSearch';
import { todayISO } from '../../src/services/dateUtils';
import { DEFAULT_SHOP_LOCAL } from '../../src/services/shopLocalSettings';
import type { AmazonShipment, LocalListing, ShopLocalSummary, ShoppingListView } from '../../src/types';
import { getTestBackend, resetTestBackend, shopLocalUpstream, type TestBackend } from '../support/backend';

let backend: TestBackend;
const today = todayISO();
const PRODUCTS = [
  { name: 'Dog Food 30 lb', asin: 'B000TEST01', cents: 6_999, local: 6_799 },
  { name: 'Paper Towels 6 Count', asin: 'B000TEST02', cents: 1_299, local: 1_199 },
  { name: 'Dish Soap 24 oz', asin: 'B000TEST03', cents: 450, local: 499 },
  { name: 'Whole Bean Coffee', asin: 'B000TEST04', cents: 1_399, local: undefined },
];
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const STORE = 'https://fabrikamfeed.example';

const call = async <T>(path: string, body?: unknown) => {
  const response = await backend.app.fetch(new Request(`http://localhost${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  return { status: response.status, body: (await response.json()) as T };
};

/** Four products bought on Amazon, all four found at one local store (one without a price on its page). */
async function household(): Promise<Record<string, number>> {
  const shipments: AmazonShipment[] = PRODUCTS.map((product, index) => ({
    orderId: `111-000000${index}-0000000`,
    orderDate: '2026-09-02',
    shipDate: '2026-09-02',
    items: [{ name: product.name, asin: product.asin, quantity: 1, unitPriceCents: product.cents, shippingCents: 0, discountCents: 0 }],
    totalCents: product.cents,
  }));
  await call('/api/import/amazon/commit', { shipments });
  await call('/api/shop-local/run', {});
  await call('/api/shop-local/run', {});
  const { rows } = await backend.db.query<{ id: number; name: string }>('SELECT id, name FROM products');
  return Object.fromEntries(rows.map((row) => [row.name, row.id]));
}

beforeEach(async () => {
  await resetTestBackend();
  backend = await getTestBackend();
  await backend.repos.saveSettings({
    ...(await backend.repos.getSettings()),
    shopLocal: { ...DEFAULT_SHOP_LOCAL, enabled: true, area: { query: 'Maple Groves, KS', label: 'Maple Groves, Kansas', city: 'Maple Groves', state: 'Kansas', lat: 38.5, lon: -97.25 } },
  });
  shopLocalUpstream.stores = async () => [{ osmId: 'node/1', name: 'Fabrikam Feed & Pet', website: STORE, lat: 38.51, lon: -97.25 }];
  shopLocalUpstream.pages = Object.fromEntries(
    PRODUCTS.map((product) => [`${STORE}/p/${slug(product.name)}`, `<h1>${product.name}</h1>${product.local === undefined ? '' : `<p>$${(product.local / 100).toFixed(2)}</p>`}`]),
  );
  shopLocalUpstream.search = {
    model: 'claude-sonnet-5-5',
    search: async (query) => {
      const product = PRODUCTS.find((each) => each.name === query.product.name)!;
      return {
        listings: [{ storeName: 'Fabrikam Feed & Pet', storeWebsite: STORE, url: `${STORE}/p/${slug(product.name)}`, title: product.name, ...(product.local !== undefined && { priceText: `$${(product.local / 100).toFixed(2)}` }) }],
        usage: { model: 'claude-sonnet-5-5', searches: 1, fetches: 0, inputTokens: 1, outputTokens: 1 },
      };
    },
  } satisfies ProductSearch;
});

describe('the local shopping list', () => {
  test('four items one store carries: one stop, one subtotal, beside what they cost before', async () => {
    const ids = await household();
    for (const product of PRODUCTS) await call('/api/shop-local/list', { productId: ids[product.name] });
    const { body: list } = await call<ShoppingListView>('/api/shop-local/list');
    expect(list.unplaced).toEqual([]);
    expect(list.stops).toHaveLength(1);
    expect(list.stops[0]).toMatchObject({ storeName: 'Fabrikam Feed & Pet', subtotalCents: 6_799 + 1_199 + 499, beforeCents: 6_999 + 1_299 + 450, unpriced: 1, miles: 0.7 });
    expect(list.stops[0]!.items.map((item) => item.name).sort()).toEqual(PRODUCTS.map((product) => product.name).sort());
    // Adding it again doesn't add it twice.
    await call('/api/shop-local/list', { productId: ids['Dog Food 30 lb'] });
    expect((await call<ShoppingListView>('/api/shop-local/list')).body.stops[0]!.items).toHaveLength(4);
  });

  test('bought by the user’s word stays in the history; a later charge at the store is asked about, then counts; “no” is never asked again', async () => {
    const ids = await household();
    await call('/api/shop-local/list', { productId: ids['Dog Food 30 lb'] });
    await call('/api/shop-local/list', { productId: ids['Paper Towels 6 Count'] });
    const card = await backend.repos.createAccount({ name: 'Northwind Card', kind: 'debt', startingBalanceCents: 0, startingBalanceDate: '2026-01-01', createdAt: '' });
    await backend.repos.bulkCreateTransactions([
      { accountId: card, date: today, description: 'DEBIT CARD FABRIKAM FEED AND PET MAPLE GROVES KS', amountCents: -6_812, source: 'simplefin', createdAt: '' },
      { accountId: card, date: today, description: 'DEBIT CARD CORNER MARKET', amountCents: -1_199, source: 'simplefin', createdAt: '' },
    ]);
    let { body: list } = await call<ShoppingListView>('/api/shop-local/list');
    // Only the charge at the store — and it's asked about, not assumed.
    expect(list.suggestions).toEqual([expect.objectContaining({ storeName: 'Fabrikam Feed & Pet', transaction: expect.objectContaining({ amountCents: -6_812 }) })]);
    expect(list.bought).toEqual([]);
    const [suggestion] = list.suggestions;
    const other = list.stops[0]!.items.find((item) => item.id !== suggestion!.itemId)!;

    // "No, that wasn't it": not asked again about that charge; the other item is now asked about it instead.
    ({ body: list } = await call<ShoppingListView>(`/api/shop-local/list/${suggestion!.itemId}/answer`, { transactionId: suggestion!.transaction.id, yes: false, storeId: suggestion!.storeId }));
    expect(list.suggestions.map((each) => each.itemId)).toEqual([other.id]);
    ({ body: list } = await call<ShoppingListView>(`/api/shop-local/list/${other.id}/answer`, { transactionId: suggestion!.transaction.id, yes: true, storeId: suggestion!.storeId }));
    expect(list.bought).toEqual([expect.objectContaining({ productName: other.name, storeName: 'Fabrikam Feed & Pet', by: 'confirmed' })]);
    expect(list.actedOn).toEqual({ count: 1, cents: 6_812 });

    // Bought by the user's word.
    ({ body: list } = await call<ShoppingListView>(`/api/shop-local/list/${suggestion!.itemId}/bought`, { storeId: suggestion!.storeId }));
    expect(list.stops).toEqual([]);
    expect(list.bought.map((each) => each.by).sort()).toEqual(['confirmed', 'user']);
    expect(list.actedOn.count).toBe(2);
    expect((await call(`/api/shop-local/list/${suggestion!.itemId}/bought`, {})).status).toBe(404);
  });

  test('saved, dismissed and on the list show on the opportunities; a flagged listing stops counting (and counts again when unflagged)', async () => {
    const ids = await household();
    const dogFood = ids['Dog Food 30 lb']!;
    await call(`/api/shop-local/products/${dogFood}/feedback`, { saved: true });
    await call(`/api/shop-local/products/${ids['Dish Soap 24 oz']}/feedback`, { dismissed: true });
    await call('/api/shop-local/list', { productId: dogFood });
    const summary = async () => (await call<ShopLocalSummary>('/api/shop-local/summary?from=2026-01-01&to=2026-12-31')).body;
    const before = await summary();
    expect(before.products.find((product) => product.productId === dogFood)).toMatchObject({ saved: true, onList: true });
    expect(before.products.find((product) => product.productId === ids['Dish Soap 24 oz'])).toMatchObject({ dismissed: true });

    const listing = (await call<{ listings: LocalListing[] }>(`/api/shop-local/products/${dogFood}`)).body.listings[0]!;
    await call(`/api/shop-local/listings/${listing.id}/flag`, { flagged: true });
    const flagged = await summary();
    expect(flagged.potentialLocalCents).toBe(before.potentialLocalCents - 6_999);
    expect(flagged.products.find((product) => product.productId === dogFood)!.best).toBeUndefined();
    expect((await call<{ listings: LocalListing[] }>(`/api/shop-local/products/${dogFood}`)).body.listings[0]).toMatchObject({ flagged: true });
    // Nor is it a stop on the list any more.
    expect((await call<ShoppingListView>('/api/shop-local/list')).body.unplaced.map((item) => item.productId)).toEqual([dogFood]);

    await call(`/api/shop-local/listings/${listing.id}/flag`, { flagged: false });
    expect((await summary()).potentialLocalCents).toBe(before.potentialLocalCents);
  });

  test('requests are checked', async () => {
    expect((await call('/api/shop-local/list', { productId: 999999 })).status).toBe(404);
    expect((await call('/api/shop-local/products/1/feedback', {})).status).toBe(400);
    expect((await call('/api/shop-local/listings/999999/flag', { flagged: true })).status).toBe(404);
    expect((await call('/api/shop-local/list/999999/answer', { transactionId: 1, yes: true })).status).toBe(404);
  });
});
