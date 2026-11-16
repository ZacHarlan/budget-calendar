import type { ISODate, ListingAvailability, LocalDeal, MatchTier, PriceTolerance, ProductOpportunity, RecurringRule, RetailerKind, ScorePart, ShopLocalSummary, StoreOwnership } from '../types';
import { dayIndex, isoFromDayIndex } from './dateUtils';
import { isOccasion } from './occasions';
import { identityWords } from './products';
import { nationalChainOf } from './storeOwnership';

/**
 * Local Shopping Opportunities — every figure, computed here and nowhere
 * else, so the tiles, the bar, the lists and their details agree to the cent.
 *
 *  - Analyzed spending: purchase lines (receipts, Amazon orders) linked to a
 *    product, in categories a local store could sell (ELIGIBLE_CATEGORIES),
 *    after their discounts. Bank charges in those categories with no itemized
 *    receipt are counted apart (not analyzable product by product).
 *  - A listing QUALIFIES when it's an exact or strong match, or the same
 *    product in another package size (judged on the store's page), at a
 *    store not known to be a chain — or any store, when chains are included.
 *  - Potential local spending: a purchase counts ONCE when its product has a
 *    qualifying listing, however many stores have one. So it never exceeds
 *    the analyzed spending, and coverage never exceeds 100%.
 *  - Savings / extra cost: over the period's actual purchases — only where a
 *    qualifying listing has a fresh price the page showed: the same package
 *    (the barcode or the size matched) compared package for package; another
 *    size of the same product compared per pound, ounce or count, for the
 *    same amount. No price, or no sizes to compare by, no figure.
 *  - A year of a product: only with MIN_PURCHASES_FOR_YEAR purchases spread
 *    over MIN_DAYS_FOR_YEAR days — otherwise "limited history", never a guess.
 *  - Actual local spending: purchases made at stores with local evidence —
 *    what already goes to local businesses, never mixed with opportunities.
 *
 * The Opportunity Score (0–100) is the sum of six parts, each documented in
 * SCORE_PARTS and returned with its explanation, so nothing about it is
 * hidden: coverage 40, match confidence 15, price fit 15, choice of stores
 * 10, distance 10, repeat purchases 10.
 */

/** Item categories a local store could sell (not rent, utilities, fees, restaurants, fuel…). */
const ELIGIBLE_CATEGORIES = new Set(['Groceries', 'Shopping', 'Home & Garden', 'Pets', 'Personal Care', 'Healthcare', 'Fitness', 'Auto & Transportation', 'Entertainment', 'Other']);
/** Bank charge categories that are mostly things bought in stores (doctor visits are Healthcare, so it's left out here). */
export const UNITEMIZED_CATEGORIES = new Set(['Groceries', 'Shopping', 'Home & Garden', 'Pets', 'Personal Care']);
const MIN_PURCHASES_FOR_YEAR = 3;
const MIN_DAYS_FOR_YEAR = 60;
const QUALIFYING: readonly MatchTier[] = ['exact', 'strong'];
const CHAINS: readonly StoreOwnership[] = ['national', 'regional'];
const LOCAL: readonly StoreOwnership[] = ['independent', 'local-chain'];

export interface Purchase {
  productId: number;
  date: ISODate;
  /** What the line cost, after the discounts printed for it. */
  amountCents: number;
  /** Packages bought. */
  quantity: number;
  category: string;
  retailer: RetailerKind;
  retailerName?: string;
}

export interface ListingFact {
  productId: number;
  listingId: number;
  storeId?: number;
  storeName: string;
  tier: MatchTier;
  ownership: StoreOwnership;
  miles?: number;
  /** A price the page showed. */
  priceCents?: number;
  stale: boolean;
  /** The same package: the barcode matched, or the size did. */
  samePackage: boolean;
  /** The same product in another package size. */
  otherSize: boolean;
  /** The listing's package in base units (grams, millilitres, items…), when its title gives it. */
  units?: { dimension: string; amount: number; label: string };
  url: string;
  /** What the page said about stock. */
  availability?: ListingAvailability;
  /** The day its page was last read (local). */
  checkedOn?: ISODate;
}

export interface ShopLocalInput {
  from: ISODate;
  to: ISODate;
  /** Every purchase, any date: the period's are counted, all of them tell how often something is bought. */
  purchases: Purchase[];
  /** Each product's package in base units, when known (for comparing another size per unit). */
  products: { id: number; name: string; units?: { dimension: string; amount: number } }[];
  listings: ListingFact[];
  unitemizedCents: number;
  settings: { priceTolerance: PriceTolerance; includeChains: boolean; radiusMiles: number };
}

/** Where a purchase was made: Amazon's orders are Amazon's; a receipt's store by its name — local only with the store's evidence. */
export function retailerOf(source: 'picture' | 'amazon', merchant: string | undefined, stores: { name: string; ownership: StoreOwnership }[]): { kind: RetailerKind; name?: string } {
  if (source === 'amazon') return { kind: 'amazon', name: 'Amazon' };
  if (!merchant) return { kind: 'unknown' };
  const chain = nationalChainOf(merchant);
  if (chain?.startsWith('walmart')) return { kind: 'walmart', name: merchant };
  if (chain === 'target') return { kind: 'target', name: merchant };
  if (chain) return { kind: 'national', name: merchant };
  const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const store = stores.find((candidate) => plain(candidate.name) === plain(merchant));
  if (store && LOCAL.includes(store.ownership)) return { kind: 'local', name: merchant };
  if (store?.ownership === 'regional') return { kind: 'regional', name: merchant };
  if (store?.ownership === 'national') return { kind: 'national', name: merchant };
  return { kind: 'unknown', name: merchant };
}

const TOLERANCE: Record<PriceTolerance, number> = { cheaper: 0, '5': 0.05, '10': 0.1, '20': 0.2, any: Number.POSITIVE_INFINITY };
const within = (localCents: number, paidCents: number, tolerance: PriceTolerance) =>
  tolerance === 'cheaper' ? localCents < paidCents : localCents <= paidCents * (1 + TOLERANCE[tolerance]);

const percent = (part: number, whole: number) => (whole > 0 ? Math.min(100, Math.round((part / whole) * 100)) : 0);
const round1 = (value: number) => Math.round(value * 10) / 10;

/** What each part of the score measures, out of how many points. */
const SCORE_PARTS: Record<ScorePart['id'], { label: string; max: number }> = {
  coverage: { label: 'Coverage', max: 40 },
  confidence: { label: 'Match confidence', max: 15 },
  price: { label: 'Price fit', max: 15 },
  choice: { label: 'Choice of stores', max: 10 },
  distance: { label: 'Distance', max: 10 },
  repeat: { label: 'Repeat purchases', max: 10 },
};

export function shopLocalSummary(input: ShopLocalInput): ShopLocalSummary {
  const { from, to, settings } = input;
  const inPeriod = input.purchases.filter((purchase) => purchase.date >= from && purchase.date <= to && ELIGIBLE_CATEGORIES.has(purchase.category));
  const names = new Map(input.products.map((product) => [product.id, product.name]));
  const unitsOf = new Map(input.products.flatMap((product) => (product.units ? [[product.id, product.units] as const] : [])));

  const qualifying = new Map<number, ListingFact[]>();
  const equivalents = new Set<number>();
  for (const listing of input.listings) {
    const chainOk = settings.includeChains || !CHAINS.includes(listing.ownership);
    if (!chainOk) continue;
    if (QUALIFYING.includes(listing.tier) || listing.otherSize) qualifying.set(listing.productId, [...(qualifying.get(listing.productId) ?? []), listing]);
    else if (listing.tier === 'equivalent') equivalents.add(listing.productId);
  }

  // Best first: exact before strong, a confirmed local owner before an unknown one, a fresh price, then closer, then cheaper.
  const rank = (listing: ListingFact) => [
    listing.tier === 'exact' ? 0 : listing.tier === 'strong' ? 1 : 2,
    LOCAL.includes(listing.ownership) ? 0 : 1,
    listing.priceCents !== undefined && !listing.stale ? 0 : 1,
    listing.miles ?? Number.POSITIVE_INFINITY,
    listing.priceCents ?? Number.POSITIVE_INFINITY,
  ];
  const compare = (a: ListingFact, b: ListingFact) => {
    const [x, y] = [rank(a), rank(b)];
    for (let i = 0; i < x.length; i += 1) if (x[i] !== y[i]) return x[i]! - y[i]!;
    return a.listingId - b.listingId;
  };

  const byProduct = new Map<number, Purchase[]>();
  for (const purchase of inPeriod) byProduct.set(purchase.productId, [...(byProduct.get(purchase.productId) ?? []), purchase]);
  const history = new Map<number, Purchase[]>();
  for (const purchase of input.purchases) history.set(purchase.productId, [...(history.get(purchase.productId) ?? []), purchase]);

  const products: ProductOpportunity[] = [];
  let savingsCents = 0;
  let extraCostCents = 0;
  let comparedProducts = 0;
  let comparedSpend = 0;
  let withinSpend = 0;
  const stores = new Set<string>();

  for (const [productId, bought] of byProduct) {
    const spentCents = bought.reduce((sum, purchase) => sum + purchase.amountCents, 0);
    const byRetailer = new Map<string, { kind: RetailerKind; name?: string; cents: number }>();
    for (const purchase of bought) {
      const key = `${purchase.retailer}|${purchase.retailerName ?? ''}`;
      const entry = byRetailer.get(key) ?? { kind: purchase.retailer, ...(purchase.retailerName && { name: purchase.retailerName }), cents: 0 };
      entry.cents += purchase.amountCents;
      byRetailer.set(key, entry);
    }
    const main = [...byRetailer.values()].sort((a, b) => b.cents - a.cents)[0]!;
    const byCategory = new Map<string, number>();
    for (const purchase of bought) byCategory.set(purchase.category, (byCategory.get(purchase.category) ?? 0) + purchase.amountCents);
    const category = [...byCategory].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0];
    const options = (qualifying.get(productId) ?? []).sort(compare);
    const best = options[0];
    for (const option of options) stores.add(option.storeId !== undefined ? `id:${option.storeId}` : `name:${option.storeName.toLowerCase()}`);

    // What the same amount would have cost locally, at a fresh price the page showed — the cheapest such listing.
    const packages = bought.reduce((sum, purchase) => sum + purchase.quantity, 0);
    const mine = unitsOf.get(productId);
    const costs = options.flatMap((option): { option: ListingFact; basis: 'package' | 'unit'; localCostCents: number }[] => {
      if (option.priceCents === undefined || option.stale || packages <= 0) return [];
      if (option.samePackage) return [{ option, basis: 'package' as const, localCostCents: option.priceCents * packages }];
      if (option.otherSize && mine && option.units && option.units.dimension === mine.dimension && option.units.amount > 0) {
        return [{ option, basis: 'unit' as const, localCostCents: Math.round((option.priceCents / option.units.amount) * mine.amount * packages) }];
      }
      return [];
    });
    const cheapest = costs.sort((a, b) => a.localCostCents - b.localCostCents)[0];
    let comparison: ProductOpportunity['comparison'];
    if (cheapest) {
      const differenceCents = cheapest.localCostCents - spentCents;
      comparison = {
        basis: cheapest.basis,
        localPriceCents: cheapest.option.priceCents!,
        ...(cheapest.basis === 'unit' && cheapest.option.units && { localPackage: cheapest.option.units.label }),
        localCostCents: cheapest.localCostCents,
        paidCents: spentCents,
        differenceCents,
        withinTolerance: within(cheapest.localCostCents, spentCents, settings.priceTolerance),
      };
      if (differenceCents < 0) savingsCents += -differenceCents;
      else extraCostCents += differenceCents;
      comparedProducts += 1;
      comparedSpend += spentCents;
      if (comparison.withinTolerance) withinSpend += spentCents;
    }

    // A year of it, only when its whole history supports one.
    const all = (history.get(productId) ?? []).slice().sort((a, b) => a.date.localeCompare(b.date));
    const span = all.length > 0 ? dayIndex(all.at(-1)!.date) - dayIndex(all[0]!.date) : 0;
    const enough = all.length >= MIN_PURCHASES_FOR_YEAR && span >= MIN_DAYS_FOR_YEAR;
    let yearly: ProductOpportunity['yearly'];
    if (enough) {
      const purchasesPerYear = round1(((all.length - 1) / span) * 365);
      const averageCents = all.reduce((sum, purchase) => sum + purchase.amountCents, 0) / all.length;
      const spendCents = Math.round(averageCents * purchasesPerYear);
      yearly = {
        purchasesPerYear,
        spendCents,
        ...(comparison && { differenceCents: Math.round((comparison.differenceCents / bought.length) * purchasesPerYear) }),
      };
    }

    products.push({
      productId,
      name: names.get(productId) ?? 'Product',
      category,
      purchases: bought.length,
      spentCents,
      retailer: main.kind,
      ...(main.name && { retailerName: main.name }),
      ...(best && {
        best: {
          listingId: best.listingId,
          ...(best.storeId !== undefined && { storeId: best.storeId }),
          storeName: best.storeName,
          tier: best.tier,
          otherSize: best.otherSize,
          ...(best.miles !== undefined && { miles: best.miles }),
          ownership: best.ownership,
          ...(best.priceCents !== undefined && { priceCents: best.priceCents }),
          stale: best.stale,
          url: best.url,
        },
      }),
      localStores: new Set(options.map((option) => option.storeId ?? option.storeName)).size,
      equivalentOnly: !best && equivalents.has(productId),
      ...(comparison && { comparison }),
      ...(yearly && { yearly }),
      limitedHistory: !enough,
    });
  }
  products.sort((a, b) => b.spentCents - a.spentCents || a.productId - b.productId);

  // Every analyzed cent in exactly one place: bought locally already, has an alternative, or not (yet).
  const analyzedCents = inPeriod.reduce((sum, purchase) => sum + purchase.amountCents, 0);
  const hasAlternative = (productId: number) => (qualifying.get(productId)?.length ?? 0) > 0;
  const split = { actualLocalCents: 0, withAlternativeCents: 0, withoutAlternativeCents: 0 };
  const breakdown = new Map<RetailerKind, { cents: number; withAlternativeCents: number }>();
  for (const purchase of inPeriod) {
    const entry = breakdown.get(purchase.retailer) ?? { cents: 0, withAlternativeCents: 0 };
    entry.cents += purchase.amountCents;
    if (purchase.retailer === 'local') split.actualLocalCents += purchase.amountCents;
    else if (hasAlternative(purchase.productId)) {
      split.withAlternativeCents += purchase.amountCents;
      entry.withAlternativeCents += purchase.amountCents;
    } else split.withoutAlternativeCents += purchase.amountCents;
    breakdown.set(purchase.retailer, entry);
  }

  const matched = products.filter((product) => product.best);
  const potentialLocalCents = matched.reduce((sum, product) => sum + product.spentCents, 0);
  const confirmedLocalCents = matched.filter((product) => LOCAL.includes(product.best!.ownership)).reduce((sum, product) => sum + product.spentCents, 0);
  const equivalentOnlyCents = products.filter((product) => product.equivalentOnly).reduce((sum, product) => sum + product.spentCents, 0);

  // -- the score: six documented parts, each rounded to a whole point, the total their sum --
  const part = (id: ScorePart['id'], share: number, explanation: string): ScorePart => ({
    id,
    ...SCORE_PARTS[id],
    points: Math.round(Math.max(0, Math.min(1, share)) * SCORE_PARTS[id].max),
    explanation,
  });
  const exactShare = potentialLocalCents > 0 ? matched.filter((product) => product.best!.tier === 'exact').reduce((sum, product) => sum + product.spentCents, 0) / potentialLocalCents : 0;
  const confidenceShare = potentialLocalCents > 0 ? exactShare + (1 - exactShare) * 0.75 : 0;
  const distances = matched.flatMap((product) => (product.best!.miles !== undefined ? [product.best!.miles] : []));
  const averageMiles = distances.length > 0 ? distances.reduce((sum, miles) => sum + miles, 0) / distances.length : null;
  const distanceShare = averageMiles === null ? 0 : averageMiles <= 5 ? 1 : Math.max(0, 1 - (averageMiles - 5) / Math.max(1, settings.radiusMiles - 5));
  const repeatCents = matched.filter((product) => (history.get(product.productId)?.length ?? 0) >= MIN_PURCHASES_FOR_YEAR).reduce((sum, product) => sum + product.spentCents, 0);
  const coverage = analyzedCents > 0 ? potentialLocalCents / analyzedCents : 0;
  const parts = [
    part('coverage', coverage, `${percent(potentialLocalCents, analyzedCents)}% of the spending analyzed has a local match.`),
    part('confidence', confidenceShare, potentialLocalCents > 0 ? `${Math.round(exactShare * 100)}% of it is an exact match (a strong match counts three quarters).` : 'No local matches yet.'),
    part('price', comparedSpend > 0 ? withinSpend / comparedSpend : 0, comparedProducts > 0 ? `${percent(withinSpend, comparedSpend)}% of what could be compared is within your price limit.` : 'No checked local prices to compare yet.'),
    part('choice', stores.size / 10, `${stores.size} local ${stores.size === 1 ? 'store has' : 'stores have'} a match (10 or more is full marks).`),
    part('distance', distanceShare, averageMiles === null ? 'No distances yet.' : `The best stores are ${round1(averageMiles)} miles away on average (5 or closer is full marks).`),
    part('repeat', potentialLocalCents > 0 ? repeatCents / potentialLocalCents : 0, `${percent(repeatCents, potentialLocalCents)}% of the matched spending is on things you buy again and again.`),
  ];

  return {
    from,
    to,
    analyzedCents,
    unitemizedCents: input.unitemizedCents,
    potentialLocalCents,
    confirmedLocalCents,
    equivalentOnlyCents,
    coveragePercent: percent(potentialLocalCents, analyzedCents),
    productsMatched: matched.length,
    businesses: stores.size,
    savings: { savingsCents, extraCostCents, netCents: savingsCents - extraCostCents, comparedProducts },
    score: { total: parts.reduce((sum, each) => sum + each.points, 0), parts },
    actualLocalCents: split.actualLocalCents,
    actualLocalPercent: percent(split.actualLocalCents, analyzedCents),
    split,
    breakdown: [...breakdown].map(([kind, entry]) => ({ kind, ...entry })).sort((a, b) => b.cents - a.cents),
    products,
  };
}

/** How close a repeat purchase must be to count as coming up — and how late it may be. */
export const DUE_WITHIN_DAYS = 7;

/**
 * Things bought regularly that are due again soon: the same rule as a year
 * of something (MIN_PURCHASES_FOR_YEAR purchases over MIN_DAYS_FOR_YEAR days),
 * due when the last purchase plus the usual gap falls within DUE_WITHIN_DAYS
 * of today — ahead, or just past. A day's lines of it (four bags on one
 * receipt, or two receipts that day) are one purchase: the gap is between
 * days, and what was paid is per package that day.
 */
export function repeatsDue(purchases: Purchase[], today: ISODate): { productId: number; lastDate: ISODate; dueDate: ISODate; intervalDays: number; lastPaidCents: number }[] {
  const byProduct = new Map<number, Purchase[]>();
  for (const purchase of purchases) if (ELIGIBLE_CATEGORIES.has(purchase.category)) byProduct.set(purchase.productId, [...(byProduct.get(purchase.productId) ?? []), purchase]);
  const due: ReturnType<typeof repeatsDue> = [];
  for (const [productId, bought] of byProduct) {
    const byDay = new Map<ISODate, { amountCents: number; quantity: number }>();
    for (const purchase of bought) {
      const day = byDay.get(purchase.date) ?? { amountCents: 0, quantity: 0 };
      byDay.set(purchase.date, { amountCents: day.amountCents + purchase.amountCents, quantity: day.quantity + (purchase.quantity || 1) });
    }
    const days = [...byDay.keys()].sort();
    const span = dayIndex(days.at(-1)!) - dayIndex(days[0]!);
    if (days.length < MIN_PURCHASES_FOR_YEAR || span < MIN_DAYS_FOR_YEAR) continue;
    const intervalDays = Math.round(span / (days.length - 1));
    const lastDate = days.at(-1)!;
    const last = byDay.get(lastDate)!;
    const dueDate = isoFromDayIndex(dayIndex(lastDate) + intervalDays);
    const away = dayIndex(dueDate) - dayIndex(today);
    if (away > DUE_WITHIN_DAYS || away < -DUE_WITHIN_DAYS) continue;
    due.push({ productId, lastDate, dueDate, intervalDays, lastPaidCents: Math.round(last.amountCents / last.quantity) });
  }
  return due.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.productId - b.productId);
}

/**
 * The due ones a local store sells for less than last time: an exact or
 * strong match of the same package, a price its page showed since that
 * purchase and still fresh, at a store not known to be a chain (unless chains
 * are included), and not out of stock. In stock only when the page said so.
 */
export function localDeals(
  due: ReturnType<typeof repeatsDue>,
  listings: ListingFact[],
  names: Map<number, string>,
  settings: { includeChains: boolean },
): LocalDeal[] {
  return due.flatMap((item): LocalDeal[] => {
    const best = listings
      .filter(
        (listing) =>
          listing.productId === item.productId &&
          QUALIFYING.includes(listing.tier) &&
          listing.samePackage &&
          listing.priceCents !== undefined &&
          !listing.stale &&
          listing.checkedOn !== undefined &&
          listing.checkedOn > item.lastDate &&
          listing.availability !== 'out-of-stock' &&
          listing.priceCents < item.lastPaidCents &&
          (settings.includeChains || !CHAINS.includes(listing.ownership)),
      )
      .sort((a, b) => a.priceCents! - b.priceCents! || (a.miles ?? Infinity) - (b.miles ?? Infinity))[0];
    if (!best) return [];
    return [
      {
        key: `local|${item.productId}|${item.dueDate}`,
        productId: item.productId,
        name: names.get(item.productId) ?? 'Product',
        dueDate: item.dueDate,
        ...(best.storeId !== undefined && { storeId: best.storeId }),
        storeName: best.storeName,
        priceCents: best.priceCents!,
        lastPaidCents: item.lastPaidCents,
        inStock: best.availability === 'in-stock',
      },
    ];
  });
}

/**
 * The recurring entry a product stands for, when there is one: an expense
 * (not an occasion) still running whose every word is in the product's name
 * ("Dog food" for "Pro Plan Adult Dog Food, 30 lb") — the most specific one.
 */
export function recurringFor(productName: string, rules: RecurringRule[], today: ISODate): RecurringRule | undefined {
  const name = new Set(identityWords(productName, undefined));
  return rules
    .filter((rule) => !isOccasion(rule) && rule.amountCents < 0 && (!rule.endDate || rule.endDate >= today))
    .map((rule) => ({ rule, words: identityWords(rule.description, undefined) }))
    .filter(({ words }) => words.length > 0 && words.every((word) => name.has(word)))
    .sort((a, b) => b.words.length - a.words.length || (a.rule.id ?? 0) - (b.rule.id ?? 0))[0]?.rule;
}
