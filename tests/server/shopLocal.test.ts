import { beforeEach, describe, expect, test } from 'vitest';
import type { OsmStore } from '../../server/shopLocal/osm';
import type { ProductSearch } from '../../server/shopLocal/webSearch';
import { ProductSearchError } from '../../server/shopLocal/webSearch';
import { DEFAULT_SHOP_LOCAL } from '../../src/services/shopLocalSettings';
import type { AmazonShipment, ShopLocalArea, ShopLocalSettings, ShopLocalStatus } from '../../src/types';
import { getDemoBackend, getTestBackend, resetTestBackend, shopLocalUpstream, type TestBackend } from '../support/backend';

let backend: TestBackend;

const AREA: ShopLocalArea = { query: 'Maple Groves, KS', label: 'Maple Groves, Contoso County, Kansas, United States', city: 'Maple Groves', state: 'Kansas', lat: 38.5, lon: -97.25 };
// About 1 mile and about 40 miles from the area.
const store = (fields: Partial<OsmStore> & { name: string }): OsmStore => ({ osmId: `node/${fields.name.length}${fields.name.charCodeAt(0)}`, lat: 38.51, lon: -97.25, ...fields });
const NEAR: OsmStore[] = [
  store({ osmId: 'node/1', name: 'Fabrikam Feed & Pet', shopType: 'pet', website: 'https://fabrikamfeed.example' }),
  store({ osmId: 'node/2', name: 'Contoso Hardware', shopType: 'hardware' }),
  store({ osmId: 'node/3', name: 'Far Away Mercantile', shopType: 'general', lat: 39.08, lon: -97.25 }),
];

const call = async <T>(path: string, body?: unknown, app = backend.app) => {
  const response = await app.fetch(new Request(`http://localhost${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  return { status: response.status, body: (await response.json()) as T };
};
const status = async () => (await call<ShopLocalStatus>('/api/shop-local')).body;
const turnOn = async (changes: Partial<ShopLocalSettings> = {}) =>
  backend.repos.saveSettings({ ...(await backend.repos.getSettings()), shopLocal: { ...DEFAULT_SHOP_LOCAL, enabled: true, area: AREA, ...changes } });

/** Products with what was spent on them (an Amazon import: no model needed), most spent first. */
async function buy(products: { name: string; asin: string; cents: number }[]) {
  const shipments: AmazonShipment[] = products.map((product, index) => ({
    orderId: `111-000000${index}-0000000`,
    orderDate: '2026-09-02',
    shipDate: '2026-09-03',
    items: [{ name: product.name, asin: product.asin, quantity: 1, unitPriceCents: product.cents, shippingCents: 0, discountCents: 0 }],
    totalCents: product.cents,
  }));
  await call('/api/import/amazon/commit', { shipments });
  const { rows } = await backend.db.query<{ id: number; name: string }>('SELECT id, name FROM products');
  return Object.fromEntries(rows.map((row) => [row.name, row.id]));
}

/** A web search that finds one listing for whatever it's asked about. */
const finder = (overrides: Partial<ProductSearch> = {}): ProductSearch => ({
  model: 'claude-sonnet-5-5',
  search: async (query) => ({
    listings: [{ storeName: 'Fabrikam Feed & Pet', storeWebsite: 'https://www.fabrikamfeed.example', url: 'https://fabrikamfeed.example/p/1', title: query.product.name, priceText: '$67.99' }],
    usage: { model: 'claude-sonnet-5-5', searches: 2, fetches: 1, inputTokens: 12_000, outputTokens: 800 },
  }),
  ...overrides,
});

beforeEach(async () => {
  await resetTestBackend();
  backend = await getTestBackend();
  shopLocalUpstream.stores = async () => NEAR;
  shopLocalUpstream.locate = async (query) => (query.includes('Nowhere') ? null : AREA);
});

describe('Shop Local — the research pipeline', () => {
  test('off until turned on, and nothing without an area: no map, no search, no lookups', async () => {
    shopLocalUpstream.search = finder();
    await buy([{ name: 'Dog Food 30 lb', asin: 'B000TEST01', cents: 6_999 }]);
    await call('/api/shop-local/run', {});
    await turnOn({ area: undefined });
    await call('/api/shop-local/run', {});
    expect(shopLocalUpstream.calls).toEqual({ locate: [], stores: [], searches: [], pages: [] });
    expect(await status()).toMatchObject({ settings: { enabled: true }, searchReady: true, month: { lookups: 0, limit: 30 } });
  });

  test('Find: the place as OpenStreetMap names it, nothing saved; a place it doesn’t know is said plainly', async () => {
    expect((await call('/api/shop-local/locate', { query: 'Maple Groves, KS' })).body).toEqual({ area: AREA });
    expect((await backend.repos.getSettings()).shopLocal).toBeUndefined();
    expect(await call('/api/shop-local/locate', { query: 'Nowhere At All' })).toMatchObject({ status: 404, body: { message: expect.stringMatching(/doesn’t know that place/) } });
    expect((await call('/api/shop-local/locate', { query: ' ' })).status).toBe(400);
  });

  test('the shops near the area are looked up once — again when the area or radius changes; only those within the radius count', async () => {
    await turnOn();
    await call('/api/shop-local/run', {});
    await call('/api/shop-local/run', {});
    expect(shopLocalUpstream.calls.stores).toEqual([{ lat: AREA.lat, lon: AREA.lon, miles: 25 }]);
    expect((await status()).stores.near).toBe(2);
    await turnOn({ radiusMiles: 50 });
    await call('/api/shop-local/run', {});
    expect(shopLocalUpstream.calls.stores).toHaveLength(2);
    expect((await status()).stores.near).toBe(3);
  });

  test('what’s spent on most is looked up first, at most 3 a run and within the month’s cap; fresh results aren’t looked up again', async () => {
    shopLocalUpstream.search = finder();
    await buy([
      { name: 'Smallest', asin: 'B000TEST01', cents: 100 },
      { name: 'Second', asin: 'B000TEST02', cents: 4_000 },
      { name: 'Biggest', asin: 'B000TEST03', cents: 9_000 },
      { name: 'Third', asin: 'B000TEST04', cents: 3_000 },
      { name: 'Fourth', asin: 'B000TEST05', cents: 2_000 },
    ]);
    await turnOn({ monthlyLookups: 4 });
    // Each run says what it did: looked up, failed, still queued, and whether the month's cap is reached.
    expect((await call<ShopLocalStatus>('/api/shop-local/run', {})).body.run).toEqual({ lookedUp: 3, failed: 0, waiting: 2, capReached: false });
    expect(shopLocalUpstream.calls.searches.map((query) => query.product.name)).toEqual(['Biggest', 'Second', 'Third']);
    expect((await call<ShopLocalStatus>('/api/shop-local/run', {})).body.run).toEqual({ lookedUp: 1, failed: 0, waiting: 1, capReached: true });
    expect((await call<ShopLocalStatus>('/api/shop-local/run', {})).body.run).toEqual({ lookedUp: 0, failed: 0, waiting: 1, capReached: true });
    // Only the run says that: the plain status has no run.
    expect((await status()).run).toBeUndefined();
    expect(shopLocalUpstream.calls.searches.map((query) => query.product.name)).toEqual(['Biggest', 'Second', 'Third', 'Fourth']);
    expect((await status()).month).toEqual({ lookups: 4, limit: 4, searches: 8, inputTokens: 48_000, outputTokens: 3_200 });

    // A listing is linked to the store near the area by its website.
    const { rows } = await backend.db.query<{ store: string; title: string; price_text: string }>(
      `SELECT s.name AS store, l.title, l.price_text FROM product_listings l JOIN local_stores s ON s.id = l.store_id JOIN products p ON p.id = l.product_id WHERE p.name = 'Biggest'`,
    );
    expect(rows).toEqual([{ store: 'Fabrikam Feed & Pet', title: 'Biggest', price_text: '$67.99' }]);

    // Next month there's room again, but what was looked up is still fresh: only what's left.
    await turnOn({ monthlyLookups: 30 });
    await call('/api/shop-local/run', {});
    expect(shopLocalUpstream.calls.searches.map((query) => query.product.name).slice(4)).toEqual(['Smallest']);
  });

  test('without an Anthropic key nothing is looked up; a product the user asks about goes first once there is one', async () => {
    const ids = await buy([
      { name: 'Biggest', asin: 'B000TEST03', cents: 9_000 },
      { name: 'Asked about', asin: 'B000TEST01', cents: 100 },
    ]);
    await turnOn({ autoResearch: false });
    await call(`/api/shop-local/research/${ids['Asked about']}`, {});
    await backend.shopLocal.whenIdle();
    expect(shopLocalUpstream.calls.searches).toEqual([]);
    expect(await status()).toMatchObject({ searchReady: false, research: { queued: 1 } });

    shopLocalUpstream.search = finder();
    await call('/api/shop-local/run', {});
    // Background lookups are off: only what was asked about.
    expect(shopLocalUpstream.calls.searches.map((query) => query.product.name)).toEqual(['Asked about']);
    expect((await call('/api/shop-local/research/999999', {})).status).toBe(404);
  });

  test('a failed lookup says why, still counts toward the cap, and is tried again tomorrow — not straight away', async () => {
    shopLocalUpstream.search = finder({
      search: async () => {
        throw new ProductSearchError('The Anthropic API refused the key. Check it in Settings › AI.', { model: 'claude-sonnet-5-5', searches: 1, fetches: 0, inputTokens: 900, outputTokens: 10 });
      },
    });
    await buy([{ name: 'Dog Food', asin: 'B000TEST01', cents: 6_999 }]);
    await turnOn();
    await call('/api/shop-local/run', {});
    await call('/api/shop-local/run', {});
    expect(shopLocalUpstream.calls.searches).toHaveLength(1);
    expect(await status()).toMatchObject({ research: { failed: 1, lastError: 'The Anthropic API refused the key. Check it in Settings › AI.' }, month: { lookups: 1, searches: 1 } });
  });

  test('PRIVACY: a lookup carries the product and the town — never what was paid, when, where it was bought, Amazon’s id, or the point', async () => {
    shopLocalUpstream.search = finder();
    await buy([{ name: 'Purina Pro Plan Adult Dog Food, 30 lb. Bag', asin: 'B000TEST01', cents: 6_999 }]);
    await backend.repos.createAccount({ name: 'Northwind Card (4242)', startingBalanceCents: 0, startingBalanceDate: '2026-09-01', createdAt: '' });
    await turnOn();
    await call('/api/shop-local/run', {});
    const [query] = shopLocalUpstream.calls.searches;
    expect(query).toEqual({
      product: { name: 'Purina Pro Plan Adult Dog Food, 30 lb. Bag', size: '30 lb' },
      area: { city: 'Maple Groves', state: 'Kansas' },
      radiusMiles: 25,
      includeChains: false,
    });
    const sent = JSON.stringify(query);
    for (const never of ['6999', '69.99', '2026-09', 'Amazon', 'B000TEST01', '111-', String(AREA.lat), String(AREA.lon), 'Northwind', '4242', 'Contoso County']) expect(sent).not.toContain(never);
  });

  test('settings are checked: the radius is one of the choices, the cap has a ceiling, and the point is kept to two decimals', async () => {
    const save = (shopLocal: unknown) => call('/api/rpc/saveSettings', { args: [{ lowBalanceThresholdCents: 10_000, shopLocal }] });
    expect((await save({ ...DEFAULT_SHOP_LOCAL, radiusMiles: 13 })).status).toBe(400);
    expect((await save({ ...DEFAULT_SHOP_LOCAL, monthlyLookups: 100_000 })).status).toBe(400);
    expect((await save({ ...DEFAULT_SHOP_LOCAL, priceTolerance: 'free' })).status).toBe(400);
    expect((await save({ ...DEFAULT_SHOP_LOCAL, area: { ...AREA, lat: 38.512345, lon: -97.256789 } })).status).toBe(200);
    expect((await backend.repos.getSettings()).shopLocal?.area).toMatchObject({ lat: 38.51, lon: -97.26 });
  });

  test('the demo looks nothing up', async () => {
    const demo = (await getDemoBackend()).app;
    expect((await call('/api/shop-local/locate', { query: 'Maple Groves, KS' }, demo)).status).toBe(403);
    expect((await call('/api/shop-local/run', {}, demo)).status).toBe(403);
    expect((await call('/api/shop-local/stores/refresh', {}, demo)).status).toBe(403);
    expect((await call('/api/shop-local/research/1', {}, demo)).status).toBe(403);
  }, 60_000);
});
