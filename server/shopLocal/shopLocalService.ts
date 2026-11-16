import type { ISODate, ListingAvailability, LocalDeal, LocalListing, LocalStore, MatchTier, Product, ReceiptItem, ShopLocalArea, ShopLocalRun, ShopLocalSettings, ShopLocalStatus, ShopLocalSummary, ShoppingListView, SizeUnit, StoreOwnership } from '../../src/types';
import { chargeAtStore, planShoppingList } from '../../src/services/shoppingList';
import { DUE_WITHIN_DAYS, type ListingFact, localDeals, type Purchase, recurringFor, repeatsDue, retailerOf, type ShopLocalInput, shopLocalSummary, UNITEMIZED_CATEGORIES } from '../../src/services/shopLocal';
import { isStale, judgeListing } from '../../src/services/productMatch';
import { baseSizeOf, netLineAmounts, words } from '../../src/services/products';
import { claimsLocalOwnership, type OwnershipEvidence, ownershipFromMap, replaces } from '../../src/services/storeOwnership';
import { addDaysISO, addMonthsISO, monthEndISO, monthStartISO, todayISO, toISODate } from '../../src/services/dateUtils';
import { milesBetween, shopLocalOf } from '../../src/services/shopLocalSettings';
import type { Db, Queryable } from '../db/client';
import type { Repos } from '../repos';
import { productById } from '../receipts/products';
import { type Geocoder, OsmError, type StoreDirectory } from './osm';
import type { PageReader, PageResult } from './pageCheck';
import { researchQuery } from './privacy';
import { type FoundListing, type ProductSearch, ProductSearchError } from './webSearch';

/**
 * Shop Local's research pipeline (step 3): the stores near the shopping
 * area, and which products get looked up, when, and how many — on the
 * scheduler or when asked, never on page load.
 *
 *  - Off until Settings › Shop Local turns it on, and nothing without an area.
 *  - Stores come from OpenStreetMap for the area and radius; looked up again
 *    when the area changes or after STORES_FRESH_DAYS.
 *  - Product lookups need an Anthropic API key (web search). Each is a paid
 *    request, so they are capped: `monthlyLookups` a calendar month, at most
 *    MAX_LOOKUPS_PER_RUN per run, one at a time, and a product's results are
 *    fresh for FRESH_DAYS (not looked up again meanwhile). A product the user
 *    asked about goes first; then what the household spends most on.
 *  - Every lookup is recorded with what it used (shop_lookups), also when it
 *    failed — that's what the cap counts and the page shows.
 *  - What a lookup sends is server/shopLocal/privacy.ts's, nothing more.
 *  - Every listing a lookup finds is then judged on the store's own page
 *    (./pageCheck.ts, src/services/productMatch.ts): match, stock, a price
 *    only when the page shows it. A store's ownership comes from the map
 *    (brand tags) or a claim the app finds on the store's own page, or the
 *    user's say-so (src/services/storeOwnership.ts).
 *  - Something bought regularly that comes due (src/services/shopLocal.ts's
 *    repeatsDue) gets its store pages read again once each time — free, no
 *    lookup, at most MAX_RECHECKS_PER_RUN products a run — and, when it was
 *    never looked up or that's gone stale, a lookup ahead of the rest (the
 *    user's own requests still first; the month's cap still holds). A cheaper
 *    price found since its last purchase is a deal (`comingUp`): on the page,
 *    and one line in the daily email.
 */

export const MAX_LOOKUPS_PER_RUN = 3;
export const FRESH_DAYS = 14;
export const STORES_FRESH_DAYS = 30;
const MAX_RECHECKS_PER_RUN = 10;
/** Products queued at once by the background run (the cap still decides how many are looked up). */
const AUTO_QUEUE = 20;
const DAY_MS = 86_400_000;

export class ShopLocalRefused extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

interface StoresState {
  /** The area and radius the stores were looked up for ("lat|lon|miles"). */
  storesFor?: string;
  storesFetchedAt?: number;
  storesError?: string;
  lastError?: string;
}

const STATE_KEY = 'shop-local-state';

interface Deps {
  db: Db;
  repos: Repos;
  geocoder: Geocoder;
  stores: StoreDirectory;
  /** Reads a store's page itself (the listings are judged on it). */
  pages: PageReader;
  /** The web search, when an Anthropic API key is saved (read each time: Settings can add or remove it). */
  productSearch: () => ProductSearch | null;
  now?: () => number;
  today?: () => ISODate;
}

const areaKey = (area: ShopLocalArea, miles: number) => `${area.lat}|${area.lon}|${miles}`;
const hostOf = (url: string | undefined) => {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, '').toLowerCase() : null;
  } catch {
    return null;
  }
};
const nameKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** What was spent on each product, and when it was last bought (receipts still on the list). */
const SPENT_SQL = `SELECT l.product_id, sum((r.items -> l.line_no ->> 'amountCents')::bigint) AS spent, max(r.receipt_date) AS last
  FROM receipt_line_products l JOIN receipts r ON r.id = l.receipt_id AND NOT r.hidden GROUP BY l.product_id`;

export type ShopLocalService = ReturnType<typeof createShopLocalService>;

type StoreRow = {
  id: number;
  name: string;
  website: string | null;
  street: string | null;
  city: string | null;
  state: string | null;
  phone: string | null;
  lat: number;
  lon: number;
  ownership: StoreOwnership;
  ownership_evidence: OwnershipEvidence | null;
};
const STORE_COLUMNS = 'id, name, website, street, city, state, phone, lat, lon, ownership, ownership_evidence';

function toStore(row: StoreRow, area: ShopLocalArea | undefined): LocalStore {
  const address = [row.street, row.city, row.state].filter(Boolean).join(', ');
  return {
    id: row.id,
    name: row.name,
    ...(area && { miles: Math.round(milesBetween(area, row) * 10) / 10 }),
    ownership: row.ownership,
    ...(row.ownership_evidence && { ownershipDetail: row.ownership_evidence.detail, ownershipSource: row.ownership_evidence.source }),
    ...(row.website && { website: row.website }),
    ...(address && { address }),
    ...(row.phone && { phone: row.phone }),
    lat: row.lat,
    lon: row.lon,
  };
}

const TIER_ORDER = `CASE l.match_tier WHEN 'exact' THEN 0 WHEN 'strong' THEN 1 WHEN 'equivalent' THEN 2 WHEN 'possible' THEN 3 ELSE 4 END`;

export function createShopLocalService({ db, repos, geocoder, stores, pages, productSearch, now = Date.now, today = todayISO }: Deps) {
  let chain: Promise<unknown> = Promise.resolve();
  let running = false;
  const serialized = <T>(work: () => Promise<T>): Promise<T> => {
    const run = chain.then(work);
    chain = run.catch(() => undefined);
    return run;
  };

  const settings = async () => shopLocalOf(await repos.getSettings());
  const month = () => today().slice(0, 7);

  async function state(): Promise<StoresState> {
    const { rows } = await db.query<{ value: StoresState }>('SELECT value FROM settings WHERE key = $1', [STATE_KEY]);
    return rows[0]?.value ?? {};
  }
  async function saveState(patch: Partial<StoresState>): Promise<void> {
    const next = { ...(await state()), ...patch };
    await db.query(`INSERT INTO settings (key, value) VALUES ($1, $2::text::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [STATE_KEY, JSON.stringify(next)]);
  }

  async function lookupsThisMonth(q: Queryable = db) {
    const { rows } = await q.query<{ n: string; searches: string; input: string; output: string }>(
      `SELECT count(*) AS n, coalesce(sum(searches), 0) AS searches, coalesce(sum(input_tokens), 0) AS input, coalesce(sum(output_tokens), 0) AS output FROM shop_lookups WHERE month = $1`,
      [month()],
    );
    const row = rows[0]!;
    return { lookups: Number(row.n), searches: Number(row.searches), inputTokens: Number(row.input), outputTokens: Number(row.output) };
  }

  /** Stores near the area, from OpenStreetMap: kept up to date by OSM id. */
  async function refreshStores(): Promise<void> {
    const current = await settings();
    if (!current.area) throw new ShopLocalRefused(409, 'Set your shopping area first.');
    const area = current.area;
    try {
      const found = await stores.storesNear(area.lat, area.lon, current.radiusMiles);
      await db.transaction(async (tx) => {
        for (const store of found) {
          await tx.query(
            `INSERT INTO local_stores (osm_id, name, shop_type, brand, brand_wikidata, operator, street, city, state, postcode, website, phone, lat, lon, last_seen_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now())
             ON CONFLICT (osm_id) DO UPDATE SET name = EXCLUDED.name, shop_type = EXCLUDED.shop_type, brand = EXCLUDED.brand, brand_wikidata = EXCLUDED.brand_wikidata,
               operator = EXCLUDED.operator, street = EXCLUDED.street, city = EXCLUDED.city, state = EXCLUDED.state, postcode = EXCLUDED.postcode,
               website = EXCLUDED.website, phone = EXCLUDED.phone, lat = EXCLUDED.lat, lon = EXCLUDED.lon, last_seen_at = now()`,
            [store.osmId, store.name, store.shopType ?? null, store.brand ?? null, store.brandWikidata ?? null, store.operator ?? null, store.street ?? null, store.city ?? null, store.state ?? null, store.postcode ?? null, store.website ?? null, store.phone ?? null, store.lat, store.lon],
          );
        }
      });
      // Who owns them, as far as the map says: a chain's brand tag (never undoing the user's say-so).
      const { rows: known } = await db.query<{ osm_id: string; ownership: StoreOwnership; ownership_evidence: OwnershipEvidence | null }>(
        'SELECT osm_id, ownership, ownership_evidence FROM local_stores WHERE osm_id = ANY($1::text[])',
        [found.map((store) => store.osmId)],
      );
      const before = new Map(known.map((row) => [row.osm_id, row.ownership_evidence ? { ownership: row.ownership, evidence: row.ownership_evidence } : null]));
      for (const store of found) {
        const judged = ownershipFromMap(store);
        if (judged && replaces(judged, before.get(store.osmId))) {
          await db.query('UPDATE local_stores SET ownership = $2, ownership_evidence = $3::text::jsonb WHERE osm_id = $1', [store.osmId, judged.ownership, JSON.stringify(judged.evidence)]);
        }
      }
      await saveState({ storesFor: areaKey(area, current.radiusMiles), storesFetchedAt: now(), storesError: undefined });
    } catch (error) {
      if (error instanceof ShopLocalRefused) throw error;
      await saveState({ storesError: error instanceof OsmError ? error.message : 'The shops near you could not be looked up just now.' });
    }
  }

  /** Stores within the radius of the area, closest first. */
  async function storesNear() {
    const current = await settings();
    if (!current.area) return [];
    const { rows } = await db.query<{ id: number; name: string; website: string | null; lat: number; lon: number }>('SELECT id, name, website, lat, lon FROM local_stores WHERE NOT hidden');
    const area = current.area;
    return rows
      .map((row) => ({ ...row, miles: milesBetween(area, row) }))
      .filter((row) => row.miles <= current.radiusMiles)
      .sort((a, b) => a.miles - b.miles);
  }

  /** What the household spends most on, not looked up lately: queued for the background run. */
  async function queueAuto(): Promise<void> {
    await db.query(
      `INSERT INTO shop_research (product_id, status, requested_by)
       SELECT p.product_id, 'queued', 'auto' FROM (${SPENT_SQL}) p
       LEFT JOIN shop_research s ON s.product_id = p.product_id
       LEFT JOIN product_feedback f ON f.product_id = p.product_id
       WHERE (f.dismissed IS NOT TRUE) AND (s.product_id IS NULL OR (s.status IN ('done', 'error') AND (s.expires_at IS NULL OR s.expires_at < now())))
       ORDER BY p.spent DESC NULLS LAST, p.last DESC NULLS LAST LIMIT $1
       ON CONFLICT (product_id) DO UPDATE SET status = 'queued', requested_by = 'auto', queued_at = now(), error = NULL`,
      [AUTO_QUEUE],
    );
  }

  /** Links each listing to a store near the area: by its website, else by its name. */
  function storeFor(listing: FoundListing, near: Awaited<ReturnType<typeof storesNear>>): number | null {
    const host = hostOf(listing.storeWebsite) ?? hostOf(listing.url);
    const byHost = host ? near.find((store) => hostOf(store.website ?? undefined) === host) : undefined;
    return (byHost ?? near.find((store) => nameKey(store.name) === nameKey(listing.storeName)))?.id ?? null;
  }

  /** A store's ownership, when the new evidence replaces what it has. */
  async function judgeOwnership(storeId: number, next: { ownership: StoreOwnership; evidence: OwnershipEvidence }): Promise<void> {
    const { rows } = await db.query<{ ownership: StoreOwnership; ownership_evidence: OwnershipEvidence | null }>('SELECT ownership, ownership_evidence FROM local_stores WHERE id = $1', [storeId]);
    const current = rows[0];
    if (!current) return;
    if (replaces(next, current.ownership_evidence ? { ownership: current.ownership, evidence: current.ownership_evidence } : null)) {
      await db.query('UPDATE local_stores SET ownership = $2, ownership_evidence = $3::text::jsonb WHERE id = $1', [storeId, next.ownership, JSON.stringify(next.evidence)]);
    }
  }

  /**
   * Each listing judged on the store's page itself (each page read once):
   * how close a match, what the page says about stock, a price only when the
   * page shows it. A claim of local ownership counts only when the app finds
   * it on the page it came from.
   */
  async function checkListings(product: Product): Promise<void> {
    const { rows } = await db.query<{ id: number; url: string; title: string; price_text: string | null; store_id: number | null; ownership_quote: string | null; ownership_url: string | null; read_before: boolean }>(
      `SELECT id, url, title, price_text, store_id, ownership_quote, ownership_url, (page_status = 'ok' AND match_tier IS NOT NULL) AS read_before
       FROM product_listings WHERE product_id = $1 ORDER BY id`,
      [product.id],
    );
    const read = new Map<string, Promise<PageResult>>();
    const page = (url: string) => read.get(url) ?? (read.set(url, pages.read(url)), read.get(url)!);
    for (const listing of rows) {
      const result = await page(listing.url);
      // A page that can't be read now (the store's site down) keeps what it showed when it could — the match, the price and
      // when that was are left as they are, so it's tried again next time. Only a listing never read is judged without its page.
      if (result.status !== 'ok' && listing.read_before) continue;
      const judged = judgeListing(product, { title: listing.title, ...(listing.price_text && { priceText: listing.price_text }) }, result.status === 'ok' ? result.facts : null);
      await db.query(
        `UPDATE product_listings SET page_status = $2, checked_at = $3, match_tier = $4, availability = $5, price_cents = $6, evidence = $7::text::jsonb WHERE id = $1`,
        [listing.id, result.status, new Date(now()).toISOString(), judged.tier, judged.availability, judged.priceCents ?? null, JSON.stringify(judged.evidence)],
      );
      if (listing.store_id && listing.ownership_quote && listing.ownership_url && claimsLocalOwnership(listing.ownership_quote)) {
        const claimPage = await page(listing.ownership_url);
        if (claimPage.status === 'ok' && words(claimPage.facts.text).join(' ').includes(words(listing.ownership_quote).join(' '))) {
          await judgeOwnership(listing.store_id, {
            ownership: 'independent',
            evidence: { source: 'page', detail: 'The store’s own page says it is locally owned.', url: listing.ownership_url, quote: listing.ownership_quote.slice(0, 300), checkedAt: new Date(now()).toISOString() },
          });
        }
      }
    }
  }

  /** One product's lookup: its listings replace the last ones; what it used is recorded either way. */
  async function lookUp(productId: number, search: ProductSearch): Promise<'done' | 'failed' | 'skipped'> {
    const current = await settings();
    const product = await productById(db, productId);
    const query = product ? researchQuery(product, current) : null;
    if (!product || !query) {
      await db.query(`UPDATE shop_research SET status = 'error', error = 'Nothing to look up.', finished_at = now() WHERE product_id = $1`, [productId]);
      return 'skipped';
    }
    await db.query(`UPDATE shop_research SET status = 'running' WHERE product_id = $1`, [productId]);
    const record = (usage: ProductSearchError['usage'], ok: boolean) =>
      db.query(
        `INSERT INTO shop_lookups (product_id, month, model, searches, fetches, input_tokens, output_tokens, ok) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [productId, month(), usage.model, usage.searches, usage.fetches, usage.inputTokens, usage.outputTokens, ok],
      );
    try {
      const { listings, usage } = await search.search(query);
      const near = await storesNear();
      await db.transaction(async (tx) => {
        await tx.query('DELETE FROM product_listings WHERE product_id = $1', [productId]);
        for (const listing of listings) {
          await tx.query(
            `INSERT INTO product_listings (product_id, store_id, store_name, store_website, url, title, price_text, availability_text, quote, ownership_quote, ownership_url)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [productId, storeFor(listing, near), listing.storeName, listing.storeWebsite ?? null, listing.url, listing.title, listing.priceText ?? null, listing.availabilityText ?? null, listing.quote ?? null, listing.ownershipQuote ?? null, listing.ownershipUrl ?? null],
          );
        }
        await tx.query(`UPDATE shop_research SET status = 'done', error = NULL, finished_at = now(), expires_at = $2 WHERE product_id = $1`, [productId, new Date(now() + FRESH_DAYS * DAY_MS).toISOString()]);
      });
      await record(usage, true);
      // Checked on the stores' pages: a failure here leaves listings unchecked, never the lookup failed.
      await checkListings(product).catch((error: unknown) => console.error(`[shop-local] page checks failed: ${error instanceof Error ? error.message : error}`));
      return 'done';
    } catch (error) {
      const message = error instanceof ProductSearchError ? error.message : 'The lookup did not work.';
      // A failed lookup is tried again tomorrow, not straight away.
      await db.query(`UPDATE shop_research SET status = 'error', error = $2, finished_at = now(), expires_at = $3 WHERE product_id = $1`, [productId, message, new Date(now() + DAY_MS).toISOString()]);
      if (error instanceof ProductSearchError) await record(error.usage, false);
      await saveState({ lastError: message });
      return 'failed';
    }
  }

  /** Purchases, products and checked listings: what both the figures and the deals are worked out from. */
  async function gathered(): Promise<Pick<ShopLocalInput, 'purchases' | 'products' | 'listings'> & { settings: ShopLocalSettings }> {
    const current = await settings();
    const area = current.area;
    const [lines, storeRows, productRows, listingRows] = await Promise.all([
      db.query<{ id: number; source: 'picture' | 'amazon'; merchant: string | null; date: string; items: ReceiptItem[]; line_no: number; product_id: number }>(
        `SELECT r.id, r.source, r.merchant, r.receipt_date::text AS date, r.items, l.line_no, l.product_id
         FROM receipt_line_products l JOIN receipts r ON r.id = l.receipt_id AND NOT r.hidden AND r.status = 'read' WHERE r.receipt_date IS NOT NULL`,
      ),
      db.query<{ name: string; ownership: StoreOwnership }>('SELECT name, ownership FROM local_stores'),
      db.query<{ id: number; name: string; size_value: string | null; size_unit: SizeUnit | null; pack_count: number | null }>('SELECT id, name, size_value::text, size_unit, pack_count FROM products'),
      db.query<{ id: number; product_id: number; store_id: number | null; store_name: string; url: string; match_tier: MatchTier; price_cents: string | null; availability: ListingAvailability | null; checked_at: string; evidence: { code?: boolean; size?: string; otherSize?: boolean; listingSize?: { sizeValue?: number; sizeUnit?: SizeUnit; packCount?: number } } | null; ownership: StoreOwnership | null; lat: number | null; lon: number | null }>(
        `SELECT l.id, l.product_id, l.store_id, l.store_name, l.url, l.match_tier, l.price_cents::text, l.availability, to_char(l.checked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS checked_at, l.evidence,
                s.ownership, s.lat, s.lon
         FROM product_listings l LEFT JOIN local_stores s ON s.id = l.store_id WHERE l.match_tier IS NOT NULL AND NOT l.flagged`,
      ),
    ]);

    const stores = storeRows.rows;
    const nets = new Map<number, number[]>();
    const purchases: Purchase[] = lines.rows.flatMap((row) => {
      const item = row.items[row.line_no];
      if (!item) return [];
      if (!nets.has(row.id)) nets.set(row.id, netLineAmounts(row.items));
      const retailer = retailerOf(row.source, row.merchant ?? undefined, stores);
      return [{ productId: row.product_id, date: row.date, amountCents: nets.get(row.id)![row.line_no]!, quantity: item.quantity ?? 1, category: item.category, retailer: retailer.kind, ...(retailer.name && { retailerName: retailer.name }) }];
    });

    const unitsOf = (value: number | undefined, unit: SizeUnit | null | undefined, pack: number | null | undefined) => {
      if (value === undefined || !unit) return undefined;
      const { dimension, amount } = baseSizeOf(value, unit);
      return { dimension, amount: amount * (pack ?? 1), label: `${pack && pack > 1 ? `${pack} × ` : ''}${value} ${unit}` };
    };
    const products = productRows.rows.map((row) => {
      const units = unitsOf(row.size_value === null ? undefined : Number(row.size_value), row.size_unit, row.pack_count);
      return { id: row.id, name: row.name, ...(units && { units: { dimension: units.dimension, amount: units.amount } }) };
    });
    const listings: ListingFact[] = listingRows.rows.map((row) => {
      const size = row.evidence?.listingSize;
      const units = unitsOf(size?.sizeValue, size?.sizeUnit, size?.packCount);
      return {
        productId: row.product_id,
        listingId: row.id,
        ...(row.store_id !== null && { storeId: row.store_id }),
        storeName: row.store_name,
        tier: row.match_tier,
        ownership: row.ownership ?? 'unknown',
        ...(area && row.lat !== null && row.lon !== null && { miles: Math.round(milesBetween(area, { lat: row.lat, lon: row.lon }) * 10) / 10 }),
        ...(row.price_cents !== null && { priceCents: Number(row.price_cents) }),
        stale: isStale(row.checked_at, now()),
        samePackage: row.evidence?.code === true || row.evidence?.size === 'same',
        otherSize: row.evidence?.otherSize === true,
        ...(units && { units }),
        url: row.url,
        ...(row.availability && { availability: row.availability }),
        checkedOn: toISODate(new Date(row.checked_at)),
      };
    });
    return { purchases, products, listings, settings: current };
  }

  /** What the figures are worked out from: purchases, products, checked listings, receipt-less charges (src/services/shopLocal.ts does the rest). */
  async function inputs(from: ISODate, to: ISODate): Promise<ShopLocalInput> {
    const [facts, transactions, matched] = await Promise.all([
      gathered(),
      repos.listTransactionsThrough(to),
      db.query<{ transaction_id: number }>('SELECT transaction_id FROM receipts WHERE transaction_id IS NOT NULL'),
    ]);
    // Bank charges in shopping categories that no receipt or Amazon order itemizes.
    const itemized = new Set(matched.rows.map((row) => row.transaction_id));
    const unitemizedCents = transactions
      .filter((tx) => tx.date >= from && tx.amountCents < 0 && !itemized.has(tx.id!) && UNITEMIZED_CATEGORIES.has(tx.effectiveCategory ?? ''))
      .reduce((sum, tx) => sum - tx.amountCents, 0);
    return { from, to, ...facts, unitemizedCents };
  }

  /** Products the user said they're not interested in: never looked up in the background, never offered as coming up. */
  async function dismissedProducts(): Promise<Set<number>> {
    const { rows } = await db.query<{ product_id: number }>('SELECT product_id FROM product_feedback WHERE dismissed');
    return new Set(rows.map((row) => row.product_id));
  }

  /** Due products not looked up lately go ahead of the household's other spending (behind what the user asked for). */
  async function queueDue(productIds: number[]): Promise<void> {
    if (productIds.length === 0) return;
    await db.query(
      `INSERT INTO shop_research (product_id, status, requested_by) SELECT unnest($1::integer[]), 'queued', 'due'
       ON CONFLICT (product_id) DO UPDATE SET status = 'queued', requested_by = 'due', queued_at = now(), error = NULL
       WHERE (shop_research.status = 'queued' AND shop_research.requested_by = 'auto')
          OR (shop_research.status IN ('done', 'error') AND (shop_research.expires_at IS NULL OR shop_research.expires_at < now()))`,
      [productIds],
    );
  }

  /** A due product's store pages, read again once each time it comes due: when any was last read before its window opened. */
  async function recheckDue(due: ReturnType<typeof repeatsDue>): Promise<void> {
    let rechecked = 0;
    for (const item of due) {
      if (rechecked >= MAX_RECHECKS_PER_RUN) return;
      const opened = new Date(`${addDaysISO(item.dueDate, -DUE_WITHIN_DAYS)}T00:00:00`).toISOString();
      const { rows } = await db.query<{ n: string }>('SELECT count(*) AS n FROM product_listings WHERE product_id = $1 AND (checked_at IS NULL OR checked_at < $2)', [item.productId, opened]);
      if (Number(rows[0]!.n) === 0) continue;
      const product = await productById(db, item.productId);
      if (!product) continue;
      rechecked += 1;
      await checkListings(product).catch((error: unknown) => console.error(`[shop-local] page checks failed: ${error instanceof Error ? error.message : error}`));
    }
  }

  /** Bought regularly, due within a week, and cheaper at a local store than last time — with its recurring entry, when there is one. */
  async function comingUp(on: ISODate): Promise<LocalDeal[]> {
    const facts = await gathered();
    if (!facts.settings.enabled) return [];
    const names = new Map(facts.products.map((product) => [product.id, product.name]));
    const notInterested = await dismissedProducts();
    const deals = localDeals(
      repeatsDue(facts.purchases, on).filter((item) => !notInterested.has(item.productId)),
      facts.listings,
      names,
      facts.settings,
    );
    if (deals.length === 0) return deals;
    const rules = await repos.listRules();
    return deals.map((deal) => {
      const rule = recurringFor(deal.name, rules, on);
      return rule ? { ...deal, recurringName: rule.description } : deal;
    });
  }

  /** What is due: the stores when stale, then up to MAX_LOOKUPS_PER_RUN lookups within the month's cap. Says what it did. */
  async function runDue(): Promise<ShopLocalRun> {
    const outcome: ShopLocalRun = { lookedUp: 0, failed: 0, waiting: 0, capReached: false };
    const current = await settings();
    if (!current.enabled || !current.area) return outcome;
    running = true;
    try {
      const known = await state();
      const stale = known.storesFor !== areaKey(current.area, current.radiusMiles) || !known.storesFetchedAt || now() - known.storesFetchedAt > STORES_FRESH_DAYS * DAY_MS;
      if (stale) await refreshStores();

      const notInterested = await dismissedProducts();
      const due = repeatsDue((await gathered()).purchases, today()).filter((item) => !notInterested.has(item.productId));
      const search = productSearch();
      const left = current.monthlyLookups - (await lookupsThisMonth()).lookups;
      if (search) {
        if (current.autoResearch) {
          await queueAuto();
          await queueDue(due.map((item) => item.productId));
        }
        // What the user asked about first, then what's coming due, then what's spent on most.
        const { rows } = await db.query<{ product_id: number }>(
          `SELECT s.product_id FROM shop_research s LEFT JOIN (${SPENT_SQL}) p ON p.product_id = s.product_id
           WHERE s.status = 'queued' ORDER BY CASE s.requested_by WHEN 'user' THEN 0 WHEN 'due' THEN 1 ELSE 2 END, p.spent DESC NULLS LAST, s.queued_at, s.product_id LIMIT $1`,
          [Math.max(0, Math.min(left, MAX_LOOKUPS_PER_RUN))],
        );
        for (const { product_id: productId } of rows) {
          const result = await lookUp(productId, search);
          if (result === 'done') outcome.lookedUp += 1;
          if (result === 'failed') outcome.failed += 1;
        }
        const { rows: queued } = await db.query<{ n: string }>(`SELECT count(*) AS n FROM shop_research WHERE status = 'queued'`);
        outcome.waiting = Number(queued[0]!.n);
        outcome.capReached = (await lookupsThisMonth()).lookups >= current.monthlyLookups;
      }
      await recheckDue(due);
    } finally {
      running = false;
    }
    return outcome;
  }

  return {
    async status(): Promise<ShopLocalStatus> {
      const current = await settings();
      const [known, near, research, used, products] = await Promise.all([
        state(),
        storesNear(),
        db.query<{ status: string; n: string }>('SELECT status, count(*) AS n FROM shop_research GROUP BY status'),
        lookupsThisMonth(),
        db.query<{ known: string; without: string }>(
          `SELECT (SELECT count(*) FROM (${SPENT_SQL}) p) AS known,
                  (SELECT count(*) FROM receipts r WHERE NOT r.hidden AND r.status = 'read'
                     AND NOT EXISTS (SELECT 1 FROM receipt_line_products l WHERE l.receipt_id = r.id)) AS without`,
        ),
      ]);
      const count = (status: string) => Number(research.rows.find((row) => row.status === status)?.n ?? 0);
      return {
        settings: current,
        searchReady: productSearch() !== null,
        stores: { near: near.length, ...(known.storesFetchedAt && { fetchedAt: new Date(known.storesFetchedAt).toISOString() }), ...(known.storesError && { error: known.storesError }) },
        research: { queued: count('queued'), done: count('done'), failed: count('error'), running: running || count('running') > 0, ...(known.lastError && { lastError: known.lastError }) },
        products: { known: Number(products.rows[0]!.known), receiptsWithout: Number(products.rows[0]!.without) },
        month: { ...used, limit: current.monthlyLookups },
      };
    },

    /** Settings › Shop Local › Find: the place OpenStreetMap knows by what was typed (nothing is saved). */
    async locate(query: string): Promise<ShopLocalArea> {
      let area: ShopLocalArea | null;
      try {
        area = await geocoder.locate(query);
      } catch (error) {
        throw new ShopLocalRefused(409, error instanceof OsmError ? error.message : 'That place could not be looked up just now.');
      }
      if (!area) throw new ShopLocalRefused(404, 'OpenStreetMap doesn’t know that place. Try a town and state, or a ZIP code.');
      return area;
    },

    /** A product's listings, best first: each with its store (distance, ownership) and what its page showed. */
    async listings(productId: number): Promise<{ product: Product; listings: LocalListing[] }> {
      const product = await productById(db, productId);
      if (!product) throw new ShopLocalRefused(404, 'That product is no longer there.');
      const area = (await settings()).area;
      const { rows } = await db.query<Record<string, unknown>>(
        `SELECT l.id, l.store_name, l.url, l.title, l.price_text, l.price_cents, l.match_tier, l.availability, l.page_status, l.flagged,
                to_char(l.checked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS checked_at, l.store_id
         FROM product_listings l WHERE l.product_id = $1 ORDER BY ${TIER_ORDER}, l.price_cents NULLS LAST, l.id`,
        [productId],
      );
      const storeIds = [...new Set(rows.flatMap((row) => (row.store_id ? [row.store_id as number] : [])))];
      const storeRows = (await db.query<StoreRow>(`SELECT ${STORE_COLUMNS} FROM local_stores WHERE id = ANY($1::integer[])`, [storeIds])).rows;
      const byId = new Map(storeRows.map((row) => [row.id, toStore(row, area)]));
      return {
        product,
        listings: rows.map((row) => {
          const checkedAt = row.checked_at as string | null;
          const store = row.store_id ? byId.get(row.store_id as number) : undefined;
          return {
            id: row.id as number,
            storeName: row.store_name as string,
            ...(store && { store }),
            url: row.url as string,
            title: row.title as string,
            tier: (row.match_tier as LocalListing['tier']) ?? null,
            availability: (row.availability as LocalListing['availability']) ?? null,
            ...(row.price_cents !== null && row.price_cents !== undefined && { priceCents: Number(row.price_cents) }),
            ...(row.price_text ? { priceText: row.price_text as string } : {}),
            ...(checkedAt && { checkedAt }),
            stale: checkedAt ? isStale(checkedAt, now()) : false,
            ...(row.page_status ? { pageStatus: row.page_status as LocalListing['pageStatus'] } : {}),
            flagged: row.flagged === true,
          };
        }),
      };
    },

    /**
     * Local Shopping Opportunities for a period: the purchases (receipt and
     * Amazon lines linked to products, after their discounts), the checked
     * listings, and the bank charges with no itemized receipt — every figure
     * then worked out in src/services/shopLocal.ts. Reads only; never looks
     * anything up.
     */
    /** Plan › Local shopping › Coming up: reads only. */
    comingUp: () => comingUp(today()),

    /** The daily email's lines: the same deals, when Settings › Shop Local says to mention them. */
    async dealsForEmail(on: ISODate): Promise<LocalDeal[]> {
      const current = await settings();
      return current.enabled && current.emailDeals ? comingUp(on) : [];
    },

    async summary(from: ISODate, to: ISODate): Promise<ShopLocalSummary> {
      const figures = shopLocalSummary(await inputs(from, to));
      // The user's say on each product: kept handy, not interested, on the list.
      const [feedback, open] = await Promise.all([
        db.query<{ product_id: number; saved: boolean; dismissed: boolean }>('SELECT product_id, saved, dismissed FROM product_feedback'),
        db.query<{ product_id: number }>(`SELECT product_id FROM shopping_list WHERE status = 'to-buy'`),
      ]);
      const said = new Map(feedback.rows.map((row) => [row.product_id, row]));
      const listed = new Set(open.rows.map((row) => row.product_id));
      for (const product of figures.products) {
        const say = said.get(product.productId);
        if (say?.saved) product.saved = true;
        if (say?.dismissed) product.dismissed = true;
        if (listed.has(product.productId)) product.onList = true;
      }
      return figures;
    },

    /**
     * The local shopping list: what's to buy as stops (the fewest stores that
     * carry it — src/services/shoppingList.ts), "did you buy it there?" for a
     * later charge at a planned store, and what was bought. A click on a link
     * never makes anything bought; only the user's word does.
     */
    async list(): Promise<ShoppingListView> {
      const current = await settings();
      const { rows: items } = await db.query<{ id: number; product_id: number; name: string; added_at: string; not_this: number[] }>(
        `SELECT s.id, s.product_id, p.name, s.added_at::text AS added_at, s.not_this FROM shopping_list s JOIN products p ON p.id = s.product_id
         WHERE s.status = 'to-buy' ORDER BY s.added_at, s.id`,
      );
      const productIds = items.map((item) => item.product_id);
      // What a package cost the last time it was bought.
      const { rows: last } = await db.query<{ product_id: number; items: ReceiptItem[]; line_no: number }>(
        `SELECT DISTINCT ON (l.product_id) l.product_id, r.items, l.line_no FROM receipt_line_products l JOIN receipts r ON r.id = l.receipt_id AND NOT r.hidden
         WHERE l.product_id = ANY($1::integer[]) ORDER BY l.product_id, r.receipt_date DESC NULLS LAST, r.id DESC`,
        [productIds],
      );
      const lastPaid = new Map(
        last.map((row) => {
          const net = netLineAmounts(row.items)[row.line_no] ?? 0;
          return [row.product_id, Math.round(net / (row.items[row.line_no]?.quantity ?? 1))] as const;
        }),
      );
      const { rows: options } = await db.query<{ product_id: number; store_id: number; name: string; lat: number; lon: number; website: string | null; ownership: StoreOwnership; price_cents: string | null; checked_at: string; other_size: boolean }>(
        `SELECT l.product_id, s.id AS store_id, s.name, s.lat, s.lon, s.website, s.ownership, l.price_cents::text,
                to_char(l.checked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS checked_at, coalesce((l.evidence ->> 'otherSize')::boolean, false) AS other_size
         FROM product_listings l JOIN local_stores s ON s.id = l.store_id AND NOT s.hidden
         WHERE l.product_id = ANY($1::integer[]) AND NOT l.flagged AND (l.match_tier IN ('exact', 'strong') OR (l.evidence ->> 'otherSize')::boolean)`,
        [productIds],
      );
      const plan = planShoppingList(
        items.map((item) => ({ id: item.id, productId: item.product_id, name: item.name, ...(lastPaid.has(item.product_id) && { lastPaidCents: lastPaid.get(item.product_id)! }) })),
        options
          .filter((option) => current.includeChains || (option.ownership !== 'national' && option.ownership !== 'regional'))
          .map((option) => ({
            productId: option.product_id,
            storeId: option.store_id,
            storeName: option.name,
            ...(current.area && { miles: Math.round(milesBetween(current.area, option) * 10) / 10 }),
            lat: option.lat,
            lon: option.lon,
            ...(option.website && { website: option.website }),
            ...(option.price_cents !== null && !isStale(option.checked_at, now()) && { priceCents: Number(option.price_cents) }),
            otherSize: option.other_size,
          })),
      );

      // A later charge at the store an item is planned at: asked about, never assumed.
      const transactions = items.length > 0 ? await repos.listTransactionsThrough(today()) : [];
      const taken = new Set((await db.query<{ transaction_id: number }>('SELECT transaction_id FROM shopping_list WHERE transaction_id IS NOT NULL')).rows.map((row) => row.transaction_id));
      const suggestions: ShoppingListView['suggestions'] = [];
      for (const stop of plan.stops) {
        for (const entry of stop.items) {
          const item = items.find((each) => each.id === entry.id)!;
          const charge = transactions.find(
            (tx) => tx.amountCents < 0 && tx.date >= item.added_at.slice(0, 10) && !taken.has(tx.id!) && !item.not_this.includes(tx.id!) && chargeAtStore(`${tx.description} ${tx.merchant ?? ''}`, stop.storeName),
          );
          if (!charge) continue;
          taken.add(charge.id!);
          suggestions.push({ itemId: item.id, productName: item.name, storeId: stop.storeId, storeName: stop.storeName, transaction: { id: charge.id!, date: charge.date, amountCents: charge.amountCents, description: charge.description } });
        }
      }

      const { rows: bought } = await db.query<{ id: number; name: string; store: string | null; bought_at: string; bought_by: 'user' | 'confirmed'; amount_cents: string | null }>(
        `SELECT s.id, p.name, st.name AS store, to_char(s.bought_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS bought_at, s.bought_by, t.amount_cents::text
         FROM shopping_list s JOIN products p ON p.id = s.product_id LEFT JOIN local_stores st ON st.id = s.store_id LEFT JOIN transactions t ON t.id = s.transaction_id
         WHERE s.status = 'bought' AND s.bought_at > now() - interval '365 days' ORDER BY s.bought_at DESC, s.id DESC`,
      );
      return {
        ...plan,
        suggestions,
        bought: bought.map((row) => ({ id: row.id, productName: row.name, ...(row.store && { storeName: row.store }), boughtAt: row.bought_at, by: row.bought_by })),
        actedOn: { count: bought.length, cents: bought.reduce((sum, row) => sum + (row.amount_cents === null ? 0 : -Number(row.amount_cents)), 0) },
      };
    },

    async addToList(productId: number): Promise<void> {
      if (!(await productById(db, productId))) throw new ShopLocalRefused(404, 'That product is no longer there.');
      await db.query(`INSERT INTO shopping_list (product_id, status) VALUES ($1, 'to-buy') ON CONFLICT (product_id) WHERE status = 'to-buy' DO NOTHING`, [productId]);
    },

    /** The user says they bought it (at the stop it was on, when they bought it there). */
    async markBought(itemId: number, storeId: number | null): Promise<void> {
      const { rows } = await db.query(`UPDATE shopping_list SET status = 'bought', bought_at = now(), bought_by = 'user', store_id = $2 WHERE id = $1 AND status = 'to-buy' RETURNING id`, [itemId, storeId]);
      if (rows.length === 0) throw new ShopLocalRefused(404, 'That item is no longer on the list.');
    },

    async removeFromList(itemId: number): Promise<void> {
      await db.query(`UPDATE shopping_list SET status = 'removed' WHERE id = $1 AND status = 'to-buy'`, [itemId]);
    },

    /** "Did you buy it there?" — yes: bought, with that charge; no: never asked about that charge again. */
    async answer(itemId: number, transactionId: number, yes: boolean, storeId: number | null): Promise<void> {
      const { rows } = yes
        ? await db.query(
            `UPDATE shopping_list SET status = 'bought', bought_by = 'confirmed', transaction_id = $2, store_id = $3,
               bought_at = coalesce((SELECT date FROM transactions WHERE id = $2)::timestamptz, now()) WHERE id = $1 AND status = 'to-buy' RETURNING id`,
            [itemId, transactionId, storeId],
          )
        : await db.query(`UPDATE shopping_list SET not_this = array_append(not_this, $2) WHERE id = $1 AND status = 'to-buy' RETURNING id`, [itemId, transactionId]);
      if (rows.length === 0) throw new ShopLocalRefused(404, 'That item is no longer on the list.');
    },

    /** Keep a recommendation handy, or say it's not of interest. */
    async feedback(productId: number, say: { saved?: boolean; dismissed?: boolean }): Promise<void> {
      if (!(await productById(db, productId))) throw new ShopLocalRefused(404, 'That product is no longer there.');
      await db.query(
        `INSERT INTO product_feedback (product_id, saved, dismissed) VALUES ($1, coalesce($2, false), coalesce($3, false))
         ON CONFLICT (product_id) DO UPDATE SET saved = coalesce($2, product_feedback.saved), dismissed = coalesce($3, product_feedback.dismissed), updated_at = now()`,
        [productId, say.saved ?? null, say.dismissed ?? null],
      );
    },

    /** "Not the same product": the listing stops counting anywhere (and counts again when unflagged). */
    async flagListing(listingId: number, flagged: boolean): Promise<void> {
      const { rows } = await db.query('UPDATE product_listings SET flagged = $2 WHERE id = $1 RETURNING id', [listingId, flagged]);
      if (rows.length === 0) throw new ShopLocalRefused(404, 'That listing is no longer there.');
    },

    /**
     * Local businesses near the area that carry something the household buys
     * (a qualifying listing), with how many of those products and what was
     * spent on them over the last year — closest first among equals.
     */
    async businesses(): Promise<(LocalStore & { products: number; pricedProducts: number; yearCents: number })[]> {
      const current = await settings();
      if (!current.area) return [];
      const yearAgo = addDaysISO(today(), -365);
      const data = await inputs(yearAgo, today());
      const qualifies = (listing: ListingFact) => (listing.tier === 'exact' || listing.tier === 'strong' || listing.otherSize) && (current.includeChains || (listing.ownership !== 'national' && listing.ownership !== 'regional'));
      const spent = new Map<number, number>();
      for (const purchase of data.purchases) if (purchase.date >= yearAgo) spent.set(purchase.productId, (spent.get(purchase.productId) ?? 0) + purchase.amountCents);
      const byStore = new Map<number, ListingFact[]>();
      for (const listing of data.listings) if (listing.storeId !== undefined && qualifies(listing)) byStore.set(listing.storeId, [...(byStore.get(listing.storeId) ?? []), listing]);
      const near = new Map((await storesNear()).map((store) => [store.id, store]));
      const { rows } = await db.query<StoreRow>(`SELECT ${STORE_COLUMNS} FROM local_stores WHERE id = ANY($1::integer[]) AND NOT hidden`, [[...byStore.keys()].filter((id) => near.has(id))]);
      return rows
        .map((row) => {
          const listings = byStore.get(row.id)!;
          const products = new Set(listings.map((listing) => listing.productId));
          return {
            ...toStore(row, current.area),
            products: products.size,
            pricedProducts: new Set(listings.filter((listing) => listing.priceCents !== undefined && !listing.stale).map((listing) => listing.productId)).size,
            yearCents: [...products].reduce((sum, productId) => sum + (spent.get(productId) ?? 0), 0),
          };
        })
        .sort((a, b) => b.yearCents - a.yearCents || (a.miles ?? 0) - (b.miles ?? 0) || a.id - b.id);
    },

    /** Month by month (the last `months`, this one included): what was analyzed, what had a local match (by today's listings), and what was bought locally. */
    async trend(months: number): Promise<{ month: string; analyzedCents: number; potentialLocalCents: number; actualLocalCents: number }[]> {
      const end = today();
      const first = addMonthsISO(monthStartISO(end), -(months - 1));
      const data = await inputs(first, end);
      return Array.from({ length: months }, (_, index) => {
        const from = addMonthsISO(first, index);
        const figures = shopLocalSummary({ ...data, from, to: monthEndISO(from) });
        return { month: from.slice(0, 7), analyzedCents: figures.analyzedCents, potentialLocalCents: figures.potentialLocalCents, actualLocalCents: figures.actualLocalCents };
      });
    },

    /** The user's say-so about who owns a store: it wins, and stays through map refreshes. */
    async setOwnership(storeId: number, ownership: StoreOwnership): Promise<void> {
      const { rows } = await db.query('SELECT 1 FROM local_stores WHERE id = $1', [storeId]);
      if (rows.length === 0) throw new ShopLocalRefused(404, 'That store is no longer there.');
      await judgeOwnership(storeId, { ownership, evidence: { source: 'user', detail: 'You said so.', checkedAt: new Date(now()).toISOString() } });
    },

    /** "Find stores now": the shops near the area, looked up again. */
    refreshStores: () => serialized(refreshStores),

    /** "Look it up": this product goes first in the next run (and the run starts now). */
    async request(productId: number): Promise<void> {
      if (!(await productById(db, productId))) throw new ShopLocalRefused(404, 'That product is no longer there.');
      await db.query(
        `INSERT INTO shop_research (product_id, status, requested_by) VALUES ($1, 'queued', 'user')
         ON CONFLICT (product_id) DO UPDATE SET status = 'queued', requested_by = 'user', queued_at = now(), error = NULL WHERE shop_research.status <> 'running'`,
        [productId],
      );
      void serialized(runDue);
    },

    /** The scheduler's run (and "Look up now"): one at a time. */
    runDue: () => serialized(runDue),

    /** A run cut off by a restart is queued again. */
    async failInterrupted(): Promise<void> {
      await db.query(`UPDATE shop_research SET status = 'queued' WHERE status = 'running'`);
    },

    whenIdle: (): Promise<void> => chain.then(() => undefined),
  };
}
