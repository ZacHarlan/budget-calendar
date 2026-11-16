import { beforeEach, describe, expect, test } from 'vitest';
import type { OsmStore } from '../../server/shopLocal/osm';
import type { FoundListing, ProductSearch } from '../../server/shopLocal/webSearch';
import { DEFAULT_SHOP_LOCAL } from '../../src/services/shopLocalSettings';
import type { LocalListing, Product, ShopLocalArea } from '../../src/types';
import { getDemoBackend, getTestBackend, resetTestBackend, shopLocalUpstream, type TestBackend } from '../support/backend';

let backend: TestBackend;

const AREA: ShopLocalArea = { query: 'Maple Groves, KS', label: 'Maple Groves, Kansas, United States', city: 'Maple Groves', state: 'Kansas', lat: 38.5, lon: -97.25 };
const STORES: OsmStore[] = [
  { osmId: 'node/1', name: 'Fabrikam Feed & Pet', shopType: 'pet', website: 'https://fabrikamfeed.example', lat: 38.51, lon: -97.25 },
  { osmId: 'node/2', name: 'Petco', brand: 'Petco', shopType: 'pet', website: 'https://petco.example', lat: 38.52, lon: -97.25 },
  { osmId: 'node/3', name: 'Maple Groves Ace', brand: 'Ace Hardware', shopType: 'hardware', website: 'https://maplegrovesace.example', lat: 38.5, lon: -97.24 },
  { osmId: 'node/4', name: 'Contoso Mercantile', shopType: 'general', website: 'https://contosomerc.example', lat: 38.5, lon: -97.26 },
];
const TITLE = 'Purina Pro Plan Adult Chicken & Rice Dog Food, 30 lb';
const html = (body: string) => `<html><body>${body}</body></html>`;

const listing = (fields: Partial<FoundListing> & { storeName: string; url: string; title: string }): FoundListing => fields;
const LISTINGS: FoundListing[] = [
  listing({ storeName: 'Fabrikam Feed & Pet', url: 'https://fabrikamfeed.example/p/pro-plan-30', title: TITLE, priceText: '$67.99', ownershipQuote: 'Family owned in Maple Groves since 1962.', ownershipUrl: 'https://fabrikamfeed.example/about' }),
  listing({ storeName: 'Fabrikam Feed & Pet', url: 'https://fabrikamfeed.example/p/pro-plan-18', title: 'Purina Pro Plan Adult Chicken & Rice Dog Food, 18 lb', priceText: '$44.99' }),
  listing({ storeName: 'Petco', url: 'https://petco.example/pro-plan', title: TITLE, priceText: '$69.99', ownershipQuote: 'Your locally owned neighborhood pet store!', ownershipUrl: 'https://petco.example/about' }),
  listing({ storeName: 'Contoso Mercantile', url: 'https://contosomerc.example/dog-food', title: TITLE, priceText: '$59.99', ownershipQuote: 'Independently owned and operated.', ownershipUrl: 'https://contosomerc.example/about' }),
  // An address on the home network, as a page could put in front of a search: never fetched.
  listing({ storeName: 'Fabrikam Feed & Pet', url: 'http://192.168.1.1/admin', title: TITLE }),
];
const PAGES: Record<string, string> = {
  'https://fabrikamfeed.example/p/pro-plan-30': html(`<h1>${TITLE}</h1><p>UPC 036000291452</p><p>$67.99</p><p>In stock</p>`),
  'https://fabrikamfeed.example/p/pro-plan-18': html('<h1>Purina Pro Plan Adult Chicken &amp; Rice Dog Food, 18 lb</h1><p>$44.99</p><button>Add to cart</button>'),
  'https://fabrikamfeed.example/about': html('<p>Family owned in Maple Groves since 1962.</p>'),
  'https://petco.example/pro-plan': html(`<h1>${TITLE}</h1><p>$69.99</p>`),
  'https://petco.example/about': html('<p>Your locally owned neighborhood pet store!</p>'),
  // Contoso's page can't be reached; its "about" page doesn't say what the search said.
  'https://contosomerc.example/about': html('<p>Serving Maple Groves since 1990.</p>'),
};

const finder = (listings = LISTINGS): ProductSearch => ({
  model: 'claude-sonnet-5-5',
  search: async () => ({ listings, usage: { model: 'claude-sonnet-5-5', searches: 2, fetches: 0, inputTokens: 1_000, outputTokens: 100 } }),
});

const call = async <T>(path: string, body?: unknown, app = backend.app) => {
  const response = await app.fetch(new Request(`http://localhost${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  return { status: response.status, body: (await response.json()) as T };
};

/** The dog food, bought on Amazon; its brand and barcode as a receipt would have told. */
async function dogFood(): Promise<number> {
  await call('/api/import/amazon/commit', {
    shipments: [{ orderId: '111-0000001-0000000', orderDate: '2026-09-02', shipDate: '2026-09-03', items: [{ name: TITLE, asin: 'B000TEST01', quantity: 1, unitPriceCents: 6_999, shippingCents: 0, discountCents: 0 }], totalCents: 6_999 }],
  });
  const { rows } = await backend.db.query<{ id: number }>(`UPDATE products SET brand = 'Purina', gtin = '00036000291452' RETURNING id`);
  return rows[0]!.id;
}

const listingsOf = async (productId: number) => (await call<{ product: Product; listings: LocalListing[] }>(`/api/shop-local/products/${productId}`)).body.listings;

beforeEach(async () => {
  await resetTestBackend();
  backend = await getTestBackend();
  shopLocalUpstream.stores = async () => STORES;
  shopLocalUpstream.pages = { ...PAGES };
  shopLocalUpstream.search = finder();
  await backend.repos.saveSettings({ ...(await backend.repos.getSettings()), shopLocal: { ...DEFAULT_SHOP_LOCAL, enabled: true, area: AREA } });
});

describe('Shop Local — listings judged on the stores’ own pages', () => {
  test('each listing as its page shows it: the match, the stock, a price only when the page shows one; ownership only on evidence', async () => {
    const id = await dogFood();
    await call('/api/shop-local/run', {});
    const listings = await listingsOf(id);
    const at = (url: string) => listings.find((each) => each.url === url)!;

    expect(at('https://fabrikamfeed.example/p/pro-plan-30')).toMatchObject({
      tier: 'exact',
      availability: 'in-stock',
      priceCents: 6_799,
      stale: false,
      store: { name: 'Fabrikam Feed & Pet', ownership: 'independent', ownershipSource: 'page', ownershipDetail: 'The store’s own page says it is locally owned.', miles: 0.7 },
    });
    // The same food in another size: an alternative, never the same product.
    expect(at('https://fabrikamfeed.example/p/pro-plan-18')).toMatchObject({ tier: 'equivalent', availability: 'listed', priceCents: 4_499 });
    // A national chain's "locally owned" stays a national chain.
    expect(at('https://petco.example/pro-plan')).toMatchObject({ tier: 'exact', priceCents: 6_999, store: { ownership: 'national', ownershipSource: 'map' } });
    // A page that couldn't be read: a possible match, possibly carried, and the reported price isn't a price.
    expect(at('https://contosomerc.example/dog-food')).toMatchObject({ tier: 'possible', availability: 'possibly', priceText: '$59.99', pageStatus: 'unreachable', store: { ownership: 'unknown' } });
    expect(at('https://contosomerc.example/dog-food').priceCents).toBeUndefined();
    // The home-network address was refused and never asked for.
    expect(at('http://192.168.1.1/admin')).toMatchObject({ tier: 'possible', pageStatus: 'refused' });
    expect(shopLocalUpstream.calls.pages).not.toContain('http://192.168.1.1/admin');

    // Best first.
    expect(listings.map((each) => each.tier)).toEqual(['exact', 'exact', 'equivalent', 'possible', 'possible']);
  });

  test('the user’s say-so about a store wins, and a refresh of the map keeps it', async () => {
    const id = await dogFood();
    await call('/api/shop-local/run', {});
    const petco = (await listingsOf(id)).find((each) => each.storeName === 'Petco')!.store!;
    expect((await call(`/api/shop-local/stores/${petco.id}/ownership`, { ownership: 'local-chain' })).status).toBe(200);
    await call('/api/shop-local/stores/refresh', {});
    expect((await listingsOf(id)).find((each) => each.storeName === 'Petco')!.store).toMatchObject({ ownership: 'local-chain', ownershipSource: 'user', ownershipDetail: 'You said so.' });
    expect((await call('/api/shop-local/stores/999999/ownership', { ownership: 'independent' })).status).toBe(404);
    expect((await call(`/api/shop-local/stores/${petco.id}/ownership`, { ownership: 'mostly local' })).status).toBe(400);
  });

  test('a cooperative’s member is unknown on the map — its own page saying “locally owned” makes it independent, and a map refresh keeps that', async () => {
    shopLocalUpstream.search = finder([listing({ storeName: 'Maple Groves Ace', url: 'https://maplegrovesace.example/dog-food', title: TITLE, ownershipQuote: 'Locally owned by the Example family.', ownershipUrl: 'https://maplegrovesace.example/about' })]);
    shopLocalUpstream.pages['https://maplegrovesace.example/dog-food'] = html(`<h1>${TITLE}</h1>`);
    shopLocalUpstream.pages['https://maplegrovesace.example/about'] = html('<p>Locally owned by the Example family.</p>');
    const id = await dogFood();
    await call('/api/shop-local/stores/refresh', {});
    const { rows } = await backend.db.query<{ ownership: string }>(`SELECT ownership FROM local_stores WHERE osm_id = 'node/3'`);
    expect(rows[0]!.ownership).toBe('unknown');
    await call('/api/shop-local/run', {});
    await call('/api/shop-local/stores/refresh', {});
    expect((await listingsOf(id))[0]!.store).toMatchObject({ ownership: 'independent', ownershipSource: 'page' });
  });

  test('a price checked more than two weeks ago is stale', async () => {
    const id = await dogFood();
    await call('/api/shop-local/run', {});
    await backend.db.query(`UPDATE product_listings SET checked_at = now() - interval '20 days'`);
    expect((await listingsOf(id)).every((each) => each.stale)).toBe(true);
  });

  test('the demo takes no say-so about stores', async () => {
    expect((await call('/api/shop-local/stores/1/ownership', { ownership: 'independent' }, (await getDemoBackend()).app)).status).toBe(403);
  }, 60_000);
});
