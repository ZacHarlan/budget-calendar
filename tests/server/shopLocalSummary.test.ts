import { beforeEach, describe, expect, test } from 'vitest';
import type { ProductSearch } from '../../server/shopLocal/webSearch';
import { DEFAULT_SHOP_LOCAL } from '../../src/services/shopLocalSettings';
import type { AmazonShipment, ShopLocalSummary } from '../../src/types';
import { getDemoBackend, getTestBackend, resetTestBackend, shopLocalUpstream, type TestBackend } from '../support/backend';

let backend: TestBackend;
const TITLE = 'Purina Pro Plan Adult Chicken & Rice Dog Food, 30 lb';

const call = async <T>(path: string, body?: unknown, app = backend.app) => {
  const response = await app.fetch(new Request(`http://localhost${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  return { status: response.status, body: (await response.json()) as T };
};
const shipment = (orderId: string, date: string, name: string, asin: string, cents: number): AmazonShipment => ({
  orderId,
  orderDate: date,
  shipDate: date,
  items: [{ name, asin, quantity: 1, unitPriceCents: cents, shippingCents: 0, discountCents: 0 }],
  totalCents: cents,
});
const search: ProductSearch = {
  model: 'claude-sonnet-5-5',
  search: async (query) => ({
    listings: query.product.name.includes('Dog Food')
      ? [{ storeName: 'Fabrikam Feed & Pet', storeWebsite: 'https://fabrikamfeed.example', url: 'https://fabrikamfeed.example/p/pro-plan-30', title: TITLE, priceText: '$67.99', ownershipQuote: 'Family owned since 1962.', ownershipUrl: 'https://fabrikamfeed.example/about' }]
      : [],
    usage: { model: 'claude-sonnet-5-5', searches: 1, fetches: 0, inputTokens: 100, outputTokens: 10 },
  }),
};

beforeEach(async () => {
  await resetTestBackend();
  backend = await getTestBackend();
  shopLocalUpstream.stores = async () => [{ osmId: 'node/1', name: 'Fabrikam Feed & Pet', website: 'https://fabrikamfeed.example', lat: 38.51, lon: -97.25 }];
  shopLocalUpstream.pages = {
    'https://fabrikamfeed.example/p/pro-plan-30': `<h1>${TITLE}</h1><p>UPC 036000291452</p><p>$67.99</p><p>In stock</p>`,
    'https://fabrikamfeed.example/about': '<p>Family owned since 1962.</p>',
  };
  shopLocalUpstream.search = search;
  await backend.repos.saveSettings({
    ...(await backend.repos.getSettings()),
    shopLocal: { ...DEFAULT_SHOP_LOCAL, enabled: true, area: { query: 'Maple Groves, KS', label: 'Maple Groves, Kansas', city: 'Maple Groves', state: 'Kansas', lat: 38.5, lon: -97.25 } },
  });
});

describe('Local Shopping Opportunities — the summary from the database', () => {
  test('purchases, checked listings and receipt-less charges come together; every tile agrees with its details; reading looks nothing up', async () => {
    const card = await backend.repos.createAccount({ name: 'Northwind Card', kind: 'debt', startingBalanceCents: 0, startingBalanceDate: '2025-12-01', createdAt: '' });
    await backend.repos.bulkCreateTransactions([
      // The first dog food order's charge (matched to it), and a store charge with no receipt.
      { accountId: card, date: '2026-01-02', description: 'AMAZON.COM*AB12', amountCents: -6_999, source: 'simplefin', createdAt: '' },
      { accountId: card, date: '2026-03-10', description: 'CONTOSO MART #12', amountCents: -2_500, category: 'Shopping', source: 'simplefin', createdAt: '' },
    ]);
    await call('/api/import/amazon/commit', {
      shipments: [
        shipment('111-0000001-0000000', '2026-01-01', 'Purina Pro Plan Adult Chicken & Rice Dog Food, 30 lb. Bag', 'B000TEST01', 6_999),
        shipment('111-0000002-0000000', '2026-02-15', 'Purina Pro Plan Adult Chicken & Rice Dog Food, 30 lb. Bag', 'B000TEST01', 6_999),
        shipment('111-0000003-0000000', '2026-04-01', 'Purina Pro Plan Adult Chicken & Rice Dog Food, 30 lb. Bag', 'B000TEST01', 6_999),
        shipment('111-0000004-0000000', '2026-04-01', 'Paper Towels, 6 Count', 'B000TEST02', 1_299),
      ],
    });
    await backend.db.query(`UPDATE products SET brand = 'Purina', gtin = '00036000291452' WHERE name LIKE 'Purina%'`);
    await call('/api/shop-local/run', {});
    const searched = shopLocalUpstream.calls.searches.length;

    const { status, body: summary } = await call<ShopLocalSummary>('/api/shop-local/summary?from=2026-01-01&to=2026-12-31');
    expect(status).toBe(200);
    expect(summary).toMatchObject({
      analyzedCents: 3 * 6_999 + 1_299,
      unitemizedCents: 2_500,
      potentialLocalCents: 3 * 6_999,
      confirmedLocalCents: 3 * 6_999,
      coveragePercent: 94,
      productsMatched: 1,
      businesses: 1,
      // $67.99 locally instead of $69.99, three times.
      savings: { savingsCents: 600, extraCostCents: 0, netCents: 600, comparedProducts: 1 },
      actualLocalCents: 0,
      split: { actualLocalCents: 0, withAlternativeCents: 3 * 6_999, withoutAlternativeCents: 1_299 },
      breakdown: [{ kind: 'amazon', cents: 3 * 6_999 + 1_299, withAlternativeCents: 3 * 6_999 }],
    });
    const dogFood = summary.products[0]!;
    expect(dogFood).toMatchObject({
      purchases: 3,
      retailer: 'amazon',
      best: { storeName: 'Fabrikam Feed & Pet', tier: 'exact', ownership: 'independent', priceCents: 6_799, stale: false, miles: 0.7 },
      comparison: { basis: 'package', localCostCents: 3 * 6_799, paidCents: 3 * 6_999, differenceCents: -600, withinTolerance: true },
      yearly: { purchasesPerYear: 8.1 },
      limitedHistory: false,
    });
    expect(summary.products[1]).toMatchObject({ name: 'Paper Towels, 6 Count', limitedHistory: true });
    expect(summary.products[1]!.best).toBeUndefined();
    expect(summary.score.total).toBe(summary.score.parts.reduce((sum, part) => sum + part.points, 0));
    // Reading the figures never looks anything up.
    expect(shopLocalUpstream.calls.searches).toHaveLength(searched);

    // The local business behind the match, with what it carries and the year's spending on it.
    const businesses = (await call<{ businesses: { name: string; products: number; pricedProducts: number; yearCents: number; ownership: string }[] }>('/api/shop-local/businesses')).body.businesses;
    expect(businesses).toEqual([expect.objectContaining({ name: 'Fabrikam Feed & Pet', products: 1, pricedProducts: 1, ownership: 'independent' })]);
    const trend = (await call<{ months: { month: string; analyzedCents: number; potentialLocalCents: number; actualLocalCents: number }[] }>('/api/shop-local/trend')).body.months;
    expect(trend).toHaveLength(12);
    expect(trend.every((month) => month.potentialLocalCents <= month.analyzedCents && month.actualLocalCents <= month.analyzedCents)).toBe(true);

    // Another period: only what was bought in it.
    const spring = (await call<ShopLocalSummary>('/api/shop-local/summary?from=2026-04-01&to=2026-04-30')).body;
    expect(spring).toMatchObject({ analyzedCents: 6_999 + 1_299, potentialLocalCents: 6_999, unitemizedCents: 0 });
  });

  test('a period must make sense; the demo can read its own (made-up) figures', async () => {
    expect((await call('/api/shop-local/summary?from=2026-12-31&to=2026-01-01')).status).toBe(400);
    expect((await call('/api/shop-local/summary?from=soon&to=later')).status).toBe(400);
    expect((await call('/api/shop-local/summary?from=2026-01-01&to=2026-12-31', undefined, (await getDemoBackend()).app)).status).toBe(200);
  }, 60_000);
});
