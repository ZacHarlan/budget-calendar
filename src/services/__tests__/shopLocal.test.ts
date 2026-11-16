import { describe, expect, test } from 'vitest';
import type { RecurringRule, ShopLocalSummary } from '../../types';
import { addDaysISO } from '../dateUtils';
import { type ListingFact, localDeals, type Purchase, recurringFor, repeatsDue, retailerOf, type ShopLocalInput, shopLocalSummary } from '../shopLocal';

const POUND = 453.59237;
const purchase = (fields: Partial<Purchase> & { productId: number; date: string; amountCents: number }): Purchase => ({ quantity: 1, category: 'Pets', retailer: 'amazon', retailerName: 'Amazon', ...fields });
const listing = (fields: Partial<ListingFact> & { productId: number; listingId: number; storeName: string }): ListingFact => ({
  tier: 'exact',
  ownership: 'unknown',
  stale: false,
  samePackage: true,
  otherSize: false,
  url: `https://store.example/${fields.listingId}`,
  ...fields,
});
const input = (fields: Partial<ShopLocalInput>): ShopLocalInput => ({
  from: '2026-01-01',
  to: '2026-12-31',
  purchases: [],
  products: [
    { id: 1, name: 'Dog food 30 lb', units: { dimension: 'weight', amount: 30 * POUND } },
    { id: 2, name: 'Paper towels', units: { dimension: 'count', amount: 6 } },
    { id: 3, name: 'Coffee beans' },
  ],
  listings: [],
  unitemizedCents: 0,
  settings: { priceTolerance: '10', includeChains: false, radiusMiles: 25 },
  ...fields,
});

/** Every tile agrees with its details, to the cent. */
function reconciles(summary: ShopLocalSummary) {
  const matched = summary.products.filter((product) => product.best);
  expect(summary.potentialLocalCents).toBe(matched.reduce((sum, product) => sum + product.spentCents, 0));
  expect(summary.productsMatched).toBe(matched.length);
  expect(summary.split.actualLocalCents + summary.split.withAlternativeCents + summary.split.withoutAlternativeCents).toBe(summary.analyzedCents);
  expect(summary.breakdown.reduce((sum, entry) => sum + entry.cents, 0)).toBe(summary.analyzedCents);
  expect(summary.products.reduce((sum, product) => sum + product.spentCents, 0)).toBe(summary.analyzedCents);
  expect(summary.coveragePercent).toBeLessThanOrEqual(100);
  expect(summary.score.total).toBe(summary.score.parts.reduce((sum, part) => sum + part.points, 0));
  for (const part of summary.score.parts) expect(part.points).toBeLessThanOrEqual(part.max);
}

describe('Local Shopping Opportunities — the figures', () => {
  test('three stores selling one product don’t inflate anything: its purchases count once', () => {
    const summary = shopLocalSummary(
      input({
        purchases: [purchase({ productId: 1, date: '2026-03-01', amountCents: 6_999 }), purchase({ productId: 1, date: '2026-05-01', amountCents: 6_999 }), purchase({ productId: 3, date: '2026-05-02', amountCents: 1_500, category: 'Groceries' })],
        listings: [1, 2, 3].map((store) => listing({ productId: 1, listingId: store, storeId: store, storeName: `Store ${store}`, miles: store })),
      }),
    );
    expect(summary).toMatchObject({ analyzedCents: 15_498, potentialLocalCents: 13_998, coveragePercent: 90, productsMatched: 1, businesses: 3 });
    expect(summary.products.find((product) => product.productId === 1)).toMatchObject({ localStores: 3, best: { storeName: 'Store 1', miles: 1 } });
    reconciles(summary);
  });

  test('a 30 lb bag against a 15 lb bag sold locally: the same product, compared per pound', () => {
    const summary = shopLocalSummary(
      input({
        purchases: [purchase({ productId: 1, date: '2026-03-01', amountCents: 6_799 })],
        listings: [listing({ productId: 1, listingId: 1, storeId: 1, storeName: 'Fabrikam Feed & Pet', tier: 'equivalent', samePackage: false, otherSize: true, priceCents: 3_500, units: { dimension: 'weight', amount: 15 * POUND, label: '15 lb' } })],
      }),
    );
    // $35.00 for 15 lb is $70.00 for 30 lb: $2.01 more than the $67.99 paid.
    expect(summary.products[0]!.comparison).toEqual({ basis: 'unit', localPriceCents: 3_500, localPackage: '15 lb', localCostCents: 7_000, paidCents: 6_799, differenceCents: 201, withinTolerance: true });
    expect(summary.savings).toEqual({ savingsCents: 0, extraCostCents: 201, netCents: -201, comparedProducts: 1 });
    expect(summary.potentialLocalCents).toBe(6_799);
    reconciles(summary);
  });

  test('savings only from fresh prices for the same amount; a stale price or a size that can’t be compared gives none', () => {
    const summary = shopLocalSummary(
      input({
        purchases: [
          purchase({ productId: 1, date: '2026-03-01', amountCents: 6_999, quantity: 2 }),
          purchase({ productId: 2, date: '2026-03-01', amountCents: 1_200, category: 'Home & Garden' }),
          purchase({ productId: 3, date: '2026-03-01', amountCents: 1_500, category: 'Groceries' }),
        ],
        listings: [
          // Two bags at $32.50 instead of $69.99 for two: $4.99 saved.
          listing({ productId: 1, listingId: 1, storeName: 'Fabrikam Feed & Pet', priceCents: 3_250 }),
          listing({ productId: 2, listingId: 2, storeName: 'Contoso Hardware', priceCents: 900, stale: true }),
          // Strong, but its size unknown: same product, no comparison.
          listing({ productId: 3, listingId: 3, storeName: 'Corner Roasters', tier: 'strong', samePackage: false, priceCents: 1_400 }),
        ],
      }),
    );
    expect(summary.savings).toEqual({ savingsCents: 499, extraCostCents: 0, netCents: 499, comparedProducts: 1 });
    expect(summary.products.find((product) => product.productId === 2)!.comparison).toBeUndefined();
    expect(summary.products.find((product) => product.productId === 3)!.comparison).toBeUndefined();
    reconciles(summary);
  });

  test('a year of something only when its history supports it: three purchases over 60+ days', () => {
    const once = shopLocalSummary(input({ purchases: [purchase({ productId: 1, date: '2026-03-01', amountCents: 6_999 })], listings: [listing({ productId: 1, listingId: 1, storeName: 'Fabrikam', priceCents: 6_799 })] }));
    expect(once.products[0]).toMatchObject({ limitedHistory: true });
    expect(once.products[0]!.yearly).toBeUndefined();

    const often = shopLocalSummary(
      input({
        purchases: ['2026-01-01', '2026-02-15', '2026-04-01'].map((date) => purchase({ productId: 1, date, amountCents: 6_999 })),
        listings: [listing({ productId: 1, listingId: 1, storeName: 'Fabrikam', priceCents: 6_799 })],
      }),
    );
    // 3 purchases over 90 days: about 8.1 a year, $2.00 less each time.
    expect(often.products[0]).toMatchObject({ limitedHistory: false, yearly: { purchasesPerYear: 8.1, spendCents: 56_692, differenceCents: -1_620 } });
  });

  test('what’s already bought locally is actual local spending — kept apart from opportunities', () => {
    const summary = shopLocalSummary(
      input({
        purchases: [
          purchase({ productId: 1, date: '2026-03-01', amountCents: 6_999, retailer: 'local', retailerName: 'Fabrikam Feed & Pet' }),
          purchase({ productId: 1, date: '2026-04-01', amountCents: 6_999 }),
          purchase({ productId: 2, date: '2026-04-01', amountCents: 1_200, retailer: 'walmart', retailerName: 'Walmart', category: 'Home & Garden' }),
        ],
        listings: [listing({ productId: 1, listingId: 1, storeName: 'Fabrikam Feed & Pet', ownership: 'independent' })],
      }),
    );
    expect(summary.split).toEqual({ actualLocalCents: 6_999, withAlternativeCents: 6_999, withoutAlternativeCents: 1_200 });
    expect(summary).toMatchObject({ actualLocalCents: 6_999, actualLocalPercent: 46, confirmedLocalCents: 13_998 });
    expect(summary.breakdown).toEqual([
      { kind: 'local', cents: 6_999, withAlternativeCents: 0 },
      { kind: 'amazon', cents: 6_999, withAlternativeCents: 6_999 },
      { kind: 'walmart', cents: 1_200, withAlternativeCents: 0 },
    ]);
    reconciles(summary);
  });

  test('only what a local store could sell is analyzed; chains count only when included', () => {
    const purchases = [purchase({ productId: 1, date: '2026-03-01', amountCents: 6_999 }), purchase({ productId: 3, date: '2026-03-01', amountCents: 4_200, category: 'Dining & Takeout' })];
    const listings = [listing({ productId: 1, listingId: 1, storeName: 'Petco', ownership: 'national' })];
    const without = shopLocalSummary(input({ purchases, listings }));
    expect(without).toMatchObject({ analyzedCents: 6_999, potentialLocalCents: 0, businesses: 0 });
    const withChains = shopLocalSummary(input({ purchases, listings, settings: { priceTolerance: '10', includeChains: true, radiusMiles: 25 } }));
    expect(withChains).toMatchObject({ potentialLocalCents: 6_999, businesses: 1 });
    reconciles(without);
    reconciles(withChains);
  });

  test('the score is the same for the same input, its six parts add up, and each says what it measured', () => {
    const data = input({
      purchases: ['2026-01-01', '2026-02-15', '2026-04-01'].map((date) => purchase({ productId: 1, date, amountCents: 6_999 })),
      listings: [listing({ productId: 1, listingId: 1, storeId: 1, storeName: 'Fabrikam', priceCents: 6_799, miles: 3, ownership: 'independent' })],
    });
    const first = shopLocalSummary(data);
    expect(shopLocalSummary(data)).toEqual(first);
    expect(first.score.parts.map((part) => [part.id, part.points, part.max])).toEqual([
      ['coverage', 40, 40],
      ['confidence', 15, 15],
      ['price', 15, 15],
      ['choice', 1, 10],
      ['distance', 10, 10],
      ['repeat', 10, 10],
    ]);
    expect(first.score.total).toBe(91);
    expect(first.score.parts.every((part) => part.explanation.length > 0)).toBe(true);
    // Nothing found yet: zero, and it says why.
    const empty = shopLocalSummary(input({ purchases: data.purchases }));
    expect(empty.score.total).toBe(0);
    expect(empty.score.parts.find((part) => part.id === 'price')!.explanation).toBe('No checked local prices to compare yet.');
  });
});

describe('where a purchase was made', () => {
  const stores = [
    { name: 'Fabrikam Feed & Pet', ownership: 'independent' as const },
    { name: 'Northwind Foods', ownership: 'regional' as const },
  ];
  test('Amazon’s orders, a national chain’s receipt by its name, a local store only with its evidence', () => {
    expect(retailerOf('amazon', undefined, stores)).toEqual({ kind: 'amazon', name: 'Amazon' });
    expect(retailerOf('picture', 'WALMART SUPERCENTER #1234', stores)).toMatchObject({ kind: 'walmart' });
    expect(retailerOf('picture', 'Target T-1234', stores)).toMatchObject({ kind: 'target' });
    expect(retailerOf('picture', 'Petco', stores)).toMatchObject({ kind: 'national' });
    expect(retailerOf('picture', 'FABRIKAM FEED & PET', stores)).toMatchObject({ kind: 'local' });
    expect(retailerOf('picture', 'Northwind Foods', stores)).toMatchObject({ kind: 'regional' });
    expect(retailerOf('picture', 'Corner Market', stores)).toMatchObject({ kind: 'unknown' });
  });
});

describe('coming up: something bought regularly, due again soon, cheaper locally', () => {
  const D = '2026-06-15';
  // Every six weeks; last bought five weeks ago, so due in a week.
  const sixWeekly = [-119, -77, -35].map((days) => purchase({ productId: 1, date: addDaysISO(D, days), amountCents: 6_999 }));

  test('due when the last purchase plus the usual gap is within a week — ahead or just past', () => {
    expect(repeatsDue(sixWeekly, D)).toEqual([{ productId: 1, lastDate: addDaysISO(D, -35), dueDate: addDaysISO(D, 7), intervalDays: 42, lastPaidCents: 6_999 }]);
    expect(repeatsDue(sixWeekly, addDaysISO(D, -1))).toEqual([]);
    expect(repeatsDue(sixWeekly, addDaysISO(D, 14))).toHaveLength(1);
    expect(repeatsDue(sixWeekly, addDaysISO(D, 15))).toEqual([]);
  });

  test('never from too little history, and never for what isn’t shopping', () => {
    expect(repeatsDue(sixWeekly.slice(1), D)).toEqual([]);
    const close = [-49, -42, -35].map((days) => purchase({ productId: 1, date: addDaysISO(D, days), amountCents: 6_999 }));
    expect(repeatsDue(close, addDaysISO(D, -28))).toEqual([]);
    expect(repeatsDue(sixWeekly.map((each) => ({ ...each, category: 'Dining' })), D)).toEqual([]);
  });

  test('what was paid last time is per package', () => {
    const lastTwo = [...sixWeekly.slice(0, 2), purchase({ productId: 1, date: addDaysISO(D, -35), amountCents: 13_998, quantity: 2 })];
    expect(repeatsDue(lastTwo, D)[0]!.lastPaidCents).toBe(6_999);
  });

  const due = repeatsDue(sixWeekly, D);
  const names = new Map([[1, 'Dog food 30 lb']]);
  const checked = addDaysISO(D, -2);
  const priced = (fields: Partial<ListingFact> & { listingId: number }) => listing({ productId: 1, storeName: `Store ${fields.listingId}`, storeId: fields.listingId, priceCents: 6_499, checkedOn: checked, availability: 'unknown', ...fields });

  test('the cheapest same package a store’s page priced since that purchase; in stock only when the page said so', () => {
    const deals = localDeals(due, [priced({ listingId: 1, priceCents: 6_799 }), priced({ listingId: 2, priceCents: 6_499 })], names, { includeChains: false });
    expect(deals).toEqual([{ key: `local|1|${addDaysISO(D, 7)}`, productId: 1, name: 'Dog food 30 lb', dueDate: addDaysISO(D, 7), storeId: 2, storeName: 'Store 2', priceCents: 6_499, lastPaidCents: 6_999, inStock: false }]);
    expect(localDeals(due, [priced({ listingId: 1, availability: 'in-stock' })], names, { includeChains: false })[0]!.inStock).toBe(true);
    expect(localDeals(due, [priced({ listingId: 1, availability: 'listed' })], names, { includeChains: false })[0]!.inStock).toBe(false);
  });

  test('nothing from a price that isn’t lower, stale, older than the purchase, another size, only similar, out of stock, unpriced — or a chain, unless chains count', () => {
    const none = (fields: Partial<ListingFact>) => expect(localDeals(due, [priced({ listingId: 1, ...fields })], names, { includeChains: false })).toEqual([]);
    none({ priceCents: 6_999 });
    none({ stale: true });
    none({ checkedOn: addDaysISO(D, -35) });
    none({ checkedOn: undefined });
    none({ samePackage: false, otherSize: true });
    none({ tier: 'equivalent' });
    none({ tier: 'possible' });
    none({ availability: 'out-of-stock' });
    none({ priceCents: undefined });
    none({ ownership: 'national' });
    expect(localDeals(due, [priced({ listingId: 1, ownership: 'national' })], names, { includeChains: true })).toHaveLength(1);
    expect(localDeals(due, [priced({ listingId: 1, tier: 'strong' })], names, { includeChains: false })).toHaveLength(1);
  });

  test('its recurring entry: an expense still running whose every word is in the name — the most specific one', () => {
    const rule = (id: number, description: string, fields: Partial<RecurringRule> = {}): RecurringRule => ({ id, accountId: 1, description, amountCents: -6_999, frequency: { kind: 'monthlyDay', day: 1 }, startDate: '2026-01-01', createdAt: '', ...fields });
    const name = 'Pro Plan Adult Chicken & Rice Dog Food, 30 lb';
    expect(recurringFor(name, [rule(1, 'Food'), rule(2, 'Dog food')], D)?.id).toBe(2);
    expect(recurringFor(name, [rule(1, 'Chewy')], D)).toBeUndefined();
    expect(recurringFor(name, [rule(1, 'Dog food', { amountCents: 6_999 })], D)).toBeUndefined();
    expect(recurringFor(name, [rule(1, 'Dog food', { purpose: 'occasion' })], D)).toBeUndefined();
    expect(recurringFor(name, [rule(1, 'Dog food', { endDate: '2026-05-01' })], D)).toBeUndefined();
  });

  test('REGRESSION: several lines of it on one receipt are one purchase — the gap is between days, and the price per package', () => {
    // Four bags on each of three trips, six weeks apart: due six weeks after the last trip, not nine days.
    const trips = [-119, -77, -35].flatMap((days) => [1, 2, 3, 4].map(() => purchase({ productId: 1, date: addDaysISO(D, days), amountCents: 6_999 })));
    expect(repeatsDue(trips, D)).toEqual([{ productId: 1, lastDate: addDaysISO(D, -35), dueDate: addDaysISO(D, 7), intervalDays: 42, lastPaidCents: 6_999 }]);
    // Twice in one day and once more a day later is not three purchases over two months.
    const sameWeek = [-70, -70, -69].map((days) => purchase({ productId: 1, date: addDaysISO(D, days), amountCents: 6_999 }));
    expect(repeatsDue(sameWeek, D)).toEqual([]);
  });
});
