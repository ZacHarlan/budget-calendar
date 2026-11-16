import type { ISODate, ListingAvailability, MatchTier, ShopLocalArea, StoreOwnership } from '../../src/types';
import { DEFAULT_SHOP_LOCAL } from '../../src/services/shopLocalSettings';
import type { OwnershipEvidence } from '../../src/services/storeOwnership';
import type { Db } from '../db/client';

/**
 * The demo household's Shop Local: made up end to end, like everything in
 * the demo — a made-up town, made-up stores at addresses that can't exist
 * (.example), and listings "checked" on the build day. Nothing is looked up:
 * the demo has no map and no web search. It shows every grade and state the
 * page has: exact and strong matches, another size, an equivalent, a page
 * that couldn't be read, a chain, stores locally owned on their own page's
 * word, and stores whose owner nobody has said.
 */

export const DEMO_AREA: ShopLocalArea = { query: 'Maple Groves, KS', label: 'Maple Groves, Kansas (a made-up town)', city: 'Maple Groves', state: 'Kansas', lat: 38.5, lon: -97.25 };

const page = (url: string, quote: string): OwnershipEvidence => ({ source: 'page', detail: 'The store’s own page says it is locally owned.', url, quote });

const STORES: { key: string; name: string; type: string; brand?: string; website: string; street: string; lat: number; lon: number; ownership: StoreOwnership; evidence?: OwnershipEvidence }[] = [
  { key: 'pantry', name: 'Prairie Pantry Co-op', type: 'supermarket', website: 'https://prairiepantry.example', street: '210 Main St', lat: 38.503, lon: -97.248, ownership: 'independent', evidence: page('https://prairiepantry.example/about', 'Member-owned by Maple Groves families since 1978.') },
  { key: 'pet', name: 'Main Street Pet & Feed', type: 'pet', website: 'https://mainstreetpetfeed.example', street: '118 Main St', lat: 38.505, lon: -97.252, ownership: 'independent', evidence: page('https://mainstreetpetfeed.example/about', 'Family owned and operated since 1962.') },
  { key: 'hardware', name: 'Maple Groves Hardware', type: 'hardware', website: 'https://maplegroveshardware.example', street: '400 Elm Ave', lat: 38.49, lon: -97.26, ownership: 'unknown' },
  { key: 'cardinal', name: 'Cardinal Foods', type: 'supermarket', brand: 'Cardinal Foods', website: 'https://cardinalfoods.example', street: '3200 Prairie Rd', lat: 38.52, lon: -97.21, ownership: 'regional', evidence: { source: 'map', detail: 'OpenStreetMap lists it as part of the Cardinal Foods chain.' } },
  { key: 'mercantile', name: 'Willow Creek Mercantile', type: 'general', website: 'https://willowcreekmerc.example', street: '9 Willow Creek Rd', lat: 38.56, lon: -97.33, ownership: 'unknown' },
];

/** What the stores' pages showed, product by product (by the demo product's name). */
const LISTINGS: {
  product: string;
  store: string;
  title: string;
  tier: MatchTier;
  availability: ListingAvailability;
  priceCents?: number;
  samePackage?: boolean;
  otherSize?: { sizeValue: number; sizeUnit: 'lb' | 'oz' | 'ct' | 'gal' };
  pageStatus?: 'ok' | 'unreachable';
}[] = [
  { product: 'Large Eggs', store: 'pantry', title: 'Prairie Hens Large Brown Eggs, 12 ct', tier: 'exact', availability: 'in-stock', priceCents: 349, samePackage: true },
  { product: 'Large Eggs', store: 'cardinal', title: 'Cardinal Large White Eggs 12 Count', tier: 'exact', availability: 'listed', priceCents: 319, samePackage: true },
  { product: 'Whole Milk', store: 'pantry', title: 'Valley Dairy Whole Milk, 1 Gallon', tier: 'exact', availability: 'listed', priceCents: 389, samePackage: true },
  { product: 'Ground Beef', store: 'pantry', title: 'Local Grass-Fed Ground Beef 2 lb', tier: 'equivalent', availability: 'in-stock', priceCents: 1_198, otherSize: { sizeValue: 2, sizeUnit: 'lb' } },
  { product: 'Whole Bean Coffee', store: 'pantry', title: 'Maple Groves Roasting Co. Whole Bean Coffee', tier: 'strong', availability: 'listed', priceCents: 1_199 },
  { product: 'Dog Treats', store: 'pet', title: 'Farm Dog Biscuit Dog Treats', tier: 'strong', availability: 'in-stock', priceCents: 649 },
  { product: 'Paper Towels', store: 'hardware', title: 'Paper Towels, 6 Rolls', tier: 'strong', availability: 'listed', priceCents: 899 },
  { product: 'Dish Soap', store: 'hardware', title: 'Lemon Dish Liquid 24 oz', tier: 'equivalent', availability: 'listed', priceCents: 329 },
  { product: 'Laundry Detergent', store: 'hardware', title: 'Laundry Detergent', tier: 'strong', availability: 'listed', priceCents: 1_399 },
  { product: 'Toothpaste', store: 'mercantile', title: 'Toothpaste', tier: 'possible', availability: 'possibly', pageStatus: 'unreachable' },
  { product: 'Sourdough Bread', store: 'pantry', title: 'Bakehouse Sourdough Loaf', tier: 'strong', availability: 'listed' },
];

export async function seedDemoShopLocal(db: Db, today: ISODate): Promise<typeof DEFAULT_SHOP_LOCAL & { area: ShopLocalArea }> {
  const storeIds = new Map<string, number>();
  for (const [index, store] of STORES.entries()) {
    const { rows } = await db.query<{ id: number }>(
      `INSERT INTO local_stores (osm_id, name, shop_type, brand, street, city, state, website, lat, lon, ownership, ownership_evidence)
       VALUES ($1, $2, $3, $4, $5, 'Maple Groves', 'KS', $6, $7, $8, $9, $10::text::jsonb) RETURNING id`,
      [`demo/${index + 1}`, store.name, store.type, store.brand ?? null, store.street, store.website, store.lat, store.lon, store.ownership, store.evidence ? JSON.stringify(store.evidence) : null],
    );
    storeIds.set(store.key, rows[0]!.id);
  }

  const { rows: products } = await db.query<{ id: number; name: string }>('SELECT id, name FROM products');
  const productId = new Map(products.map((product) => [product.name, product.id]));
  const checkedAt = `${today}T12:00:00Z`;
  const researched = new Set<number>();
  for (const [index, listing] of LISTINGS.entries()) {
    const id = productId.get(listing.product);
    if (id === undefined) continue;
    const store = STORES.find((each) => each.key === listing.store)!;
    const ok = listing.pageStatus !== 'unreachable';
    const evidence = {
      pageRead: ok,
      onPage: ok,
      code: false,
      brand: 'unknown',
      size: listing.samePackage ? 'same' : listing.otherSize ? 'different' : 'unknown',
      variant: 'unknown',
      words: ok ? 1 : 0,
      price: listing.priceCents !== undefined,
      otherSize: listing.otherSize !== undefined,
      ...(listing.otherSize && { listingSize: listing.otherSize }),
    };
    await db.query(
      `INSERT INTO product_listings (product_id, store_id, store_name, store_website, url, title, price_text, page_status, checked_at, match_tier, availability, price_cents, evidence)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::text::jsonb)`,
      [
        id,
        storeIds.get(listing.store)!,
        store.name,
        store.website,
        `${store.website}/p/${index + 1}`,
        listing.title,
        listing.priceCents === undefined ? null : `$${(listing.priceCents / 100).toFixed(2)}`,
        listing.pageStatus ?? 'ok',
        checkedAt,
        listing.tier,
        listing.availability,
        listing.priceCents ?? null,
        JSON.stringify(evidence),
      ],
    );
    researched.add(id);
  }

  // Looked up this month, through the (made-up) month's lookups.
  for (const id of researched) {
    await db.query(`INSERT INTO shop_research (product_id, status, requested_by, finished_at, expires_at) VALUES ($1, 'done', 'auto', $2, $3)`, [id, checkedAt, `${today}T12:00:00Z`]);
    await db.query(`INSERT INTO shop_lookups (product_id, month, model, searches, fetches, input_tokens, output_tokens, ok) VALUES ($1, $2, 'claude-sonnet-5-5', 2, 1, 14000, 900, true)`, [id, today.slice(0, 7)]);
  }
  await db.query(`INSERT INTO settings (key, value) VALUES ('shop-local-state', $1::text::jsonb)`, [
    JSON.stringify({ storesFor: `${DEMO_AREA.lat}|${DEMO_AREA.lon}|${DEFAULT_SHOP_LOCAL.radiusMiles}`, storesFetchedAt: Date.parse(checkedAt) }),
  ]);
  return { ...DEFAULT_SHOP_LOCAL, enabled: true, area: DEMO_AREA };
}
