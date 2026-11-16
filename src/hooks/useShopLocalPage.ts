import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ISODate, LocalDeal, LocalListing, Product, ProductOpportunity, RetailerKind, ShopLocalStatus, ShopLocalSummary, ShoppingListView, StoreOwnership } from '../types';
import {
  addToShoppingList,
  answerShoppingSuggestion,
  flagListing,
  getComingUpDeals,
  getShoppingList,
  markShoppingBought,
  removeFromShoppingList,
  setProductFeedback,
  getLocalBusinesses,
  getProductListings,
  getShopLocalStatus,
  getShopLocalSummary,
  getShopLocalTrend,
  type LocalBusiness,
  requestProductLookup,
  runShopLocal,
  setStoreOwnership,
} from '../services/dataService';
import { addDaysISO, addMonthsISO, monthStartISO, todayISO } from '../services/dateUtils';
import { useDataVersion } from './useDataVersion';

export type LocalPeriod = 'this-month' | 'last-90' | 'trailing-12' | 'calendar-year' | 'custom';
export type OpportunitySort = 'spend' | 'savings' | 'closest' | 'frequent';
type TrendMonth = { month: string; analyzedCents: number; potentialLocalCents: number; actualLocalCents: number };

const periodRange = (period: LocalPeriod, today: ISODate, custom: { from: ISODate; to: ISODate }): { from: ISODate; to: ISODate } => {
  switch (period) {
    case 'this-month':
      return { from: monthStartISO(today), to: today };
    case 'last-90':
      return { from: addDaysISO(today, -89), to: today };
    case 'trailing-12':
      return { from: addDaysISO(addMonthsISO(today, -12), 1), to: today };
    case 'calendar-year':
      return { from: `${today.slice(0, 4)}-01-01`, to: today };
    case 'custom':
      return custom.from <= custom.to ? custom : { from: custom.to, to: custom.from };
  }
};

const LAST = Number.POSITIVE_INFINITY;

/**
 * Plan › Local shopping: the figures for a period (every one worked out on the
 * server, src/services/shopLocal.ts), the local businesses, the trend — and
 * the product list's search, sort and filters. Reading never looks anything
 * up; "Look it up" and "Look up now" do, within the month's cap.
 */
export function useShopLocalPage(): {
  period: LocalPeriod;
  setPeriod: (period: LocalPeriod) => void;
  custom: { from: ISODate; to: ISODate };
  setCustom: (range: { from: ISODate; to: ISODate }) => void;
  summary: ShopLocalSummary | null;
  status: ShopLocalStatus | null;
  businesses: LocalBusiness[];
  trend: TrendMonth[];
  error: string | null;
  busy: boolean;
  /** The product list, searched, filtered and sorted. */
  shown: ProductOpportunity[];
  categories: string[];
  query: string;
  setQuery: (query: string) => void;
  sort: OpportunitySort;
  setSort: (sort: OpportunitySort) => void;
  exactOnly: boolean;
  setExactOnly: (on: boolean) => void;
  withoutMatch: boolean;
  setWithoutMatch: (on: boolean) => void;
  category: string;
  setCategory: (category: string) => void;
  retailer: RetailerKind | null;
  setRetailer: (retailer: RetailerKind | null) => void;
  listings: (productId: number) => Promise<{ product: Product; listings: LocalListing[] }>;
  setOwnership: (storeId: number, ownership: StoreOwnership) => Promise<void>;
  lookUp: (productId: number) => Promise<void>;
  runNow: () => Promise<void>;
  /** Bought regularly, coming up, and cheaper locally than last time — each saying whether it's on the list. */
  comingUp: (LocalDeal & { onList: boolean })[];
  /** The local shopping list, and what the user does with it. */
  list: ShoppingListView | null;
  addToList: (productId: number) => Promise<void>;
  markBought: (itemId: number, storeId: number | null) => Promise<void>;
  removeFromList: (itemId: number) => Promise<void>;
  answer: (itemId: number, transactionId: number, yes: boolean, storeId: number) => Promise<void>;
  feedback: (productId: number, say: { saved?: boolean; dismissed?: boolean }) => Promise<void>;
  flag: (listingId: number, flagged: boolean) => Promise<void>;
  showDismissed: boolean;
  setShowDismissed: (on: boolean) => void;
} {
  const version = useDataVersion();
  const today = todayISO();
  const [period, setPeriod] = useState<LocalPeriod>('trailing-12');
  const [custom, setCustom] = useState({ from: addDaysISO(today, -30), to: today });
  const range = periodRange(period, today, custom);
  const [summary, setSummary] = useState<ShopLocalSummary | null>(null);
  const [status, setStatus] = useState<ShopLocalStatus | null>(null);
  const [businesses, setBusinesses] = useState<LocalBusiness[]>([]);
  const [trend, setTrend] = useState<TrendMonth[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<OpportunitySort>('spend');
  const [exactOnly, setExactOnly] = useState(false);
  const [withoutMatch, setWithoutMatch] = useState(false);
  const [category, setCategory] = useState('');
  const [retailer, setRetailer] = useState<RetailerKind | null>(null);
  const [showDismissed, setShowDismissed] = useState(false);
  const [list, setList] = useState<ShoppingListView | null>(null);
  const [deals, setDeals] = useState<LocalDeal[]>([]);

  useEffect(() => {
    let alive = true;
    Promise.all([getShopLocalSummary(range.from, range.to), getShopLocalStatus(), getLocalBusinesses(), getShopLocalTrend(), getShoppingList(), getComingUpDeals()]).then(
      ([nextSummary, nextStatus, nextBusinesses, nextTrend, nextList, nextDeals]) => {
        if (!alive) return;
        setSummary(nextSummary);
        setList(nextList);
        setDeals(nextDeals.deals);
        setStatus(nextStatus);
        setBusinesses(nextBusinesses);
        setTrend(nextTrend);
        setError(null);
      },
      (caught: unknown) => alive && setError(caught instanceof Error ? caught.message : 'Could not load Local Shopping Opportunities.'),
    );
    return () => {
      alive = false;
    };
  }, [range.from, range.to, version, reload]);

  const act = useCallback(async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      setReload((n) => n + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  }, []);

  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const list = (summary?.products ?? []).filter(
      (product) =>
        (withoutMatch || product.best) &&
        (showDismissed || !product.dismissed) &&
        (!exactOnly || product.best?.tier === 'exact') &&
        (!category || product.category === category) &&
        (!retailer || product.retailer === retailer) &&
        words.every((word) => `${product.name} ${product.best?.storeName ?? ''} ${product.retailerName ?? ''}`.toLowerCase().includes(word)),
    );
    const key: Record<OpportunitySort, (product: ProductOpportunity) => number> = {
      spend: (product) => -product.spentCents,
      // Most saved first, then the least extra; without a price comparison last.
      savings: (product) => product.comparison?.differenceCents ?? LAST,
      closest: (product) => product.best?.miles ?? LAST,
      frequent: (product) => -(product.yearly?.purchasesPerYear ?? product.purchases),
    };
    // Saved ones first, then the chosen order.
    return [...list].sort((a, b) => Number(Boolean(b.saved)) - Number(Boolean(a.saved)) || key[sort](a) - key[sort](b) || b.spentCents - a.spentCents || a.productId - b.productId);
  }, [summary, query, sort, exactOnly, withoutMatch, category, retailer, showDismissed]);

  const categories = useMemo(() => [...new Set((summary?.products ?? []).map((product) => product.category))].sort(), [summary]);
  const comingUp = useMemo(() => {
    const listed = new Set([...(list?.stops.flatMap((stop) => stop.items) ?? []), ...(list?.unplaced ?? [])].map((item) => item.productId));
    return deals.map((deal) => ({ ...deal, onList: listed.has(deal.productId) }));
  }, [deals, list]);

  return {
    period,
    setPeriod,
    custom,
    setCustom,
    summary,
    status,
    businesses,
    trend,
    error,
    busy,
    shown,
    categories,
    query,
    setQuery,
    sort,
    setSort,
    exactOnly,
    setExactOnly,
    withoutMatch,
    setWithoutMatch,
    category,
    setCategory,
    retailer,
    setRetailer,
    listings: getProductListings,
    setOwnership: (storeId, ownership) => act(() => setStoreOwnership(storeId, ownership)),
    lookUp: (productId) => act(() => requestProductLookup(productId)),
    runNow: () => act(runShopLocal),
    comingUp,
    list,
    addToList: (productId) => act(() => addToShoppingList(productId)),
    markBought: (itemId, storeId) => act(() => markShoppingBought(itemId, storeId)),
    removeFromList: (itemId) => act(() => removeFromShoppingList(itemId)),
    answer: (itemId, transactionId, yes, storeId) => act(() => answerShoppingSuggestion(itemId, transactionId, yes, storeId)),
    feedback: (productId, say) => act(() => setProductFeedback(productId, say)),
    flag: (listingId, flagged) => act(() => flagListing(listingId, flagged)),
    showDismissed,
    setShowDismissed,
  };
}
