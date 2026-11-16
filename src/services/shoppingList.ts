/**
 * The local shopping list as stops (Shop Local): the fewest stores that
 * carry everything on it — never an extra store just to send more money
 * local — then each item at the cheapest of those stores that has it. Each
 * stop's subtotal counts only prices its stores' pages showed, beside what
 * the same items cost the last time they were bought. Items no local store
 * carries are listed apart. Pure: the server gathers the options.
 */
import type { ShoppingListItem as ListItem, ShoppingStoreOption as StoreOption, ShoppingStop } from '../types';

type ShoppingPlan = { stops: ShoppingStop[]; unplaced: ListItem[] };

export function planShoppingList(items: ListItem[], options: StoreOption[]): ShoppingPlan {
  const wanted = new Set(items.map((item) => item.productId));
  const byStore = new Map<number, Map<number, StoreOption>>();
  for (const option of options) {
    if (!wanted.has(option.productId)) continue;
    const products = byStore.get(option.storeId) ?? new Map<number, StoreOption>();
    const current = products.get(option.productId);
    // One option per product per store: the one with a price, the cheaper.
    if (!current || (option.priceCents ?? Infinity) < (current.priceCents ?? Infinity)) products.set(option.productId, option);
    byStore.set(option.storeId, products);
  }

  // Fewest stores: each time, the store that has the most of what's still uncovered (cheaper, then closer, breaks a tie).
  const uncovered = new Set([...wanted].filter((productId) => [...byStore.values()].some((products) => products.has(productId))));
  const chosen: number[] = [];
  while (uncovered.size > 0) {
    const score = (storeId: number) => {
      const products = [...byStore.get(storeId)!.values()].filter((option) => uncovered.has(option.productId));
      return { count: products.length, cost: products.reduce((sum, option) => sum + (option.priceCents ?? 0), 0), miles: products[0]?.miles ?? Infinity };
    };
    const best = [...byStore.keys()]
      .filter((storeId) => !chosen.includes(storeId))
      .map((storeId) => ({ storeId, ...score(storeId) }))
      .sort((a, b) => b.count - a.count || a.cost - b.cost || a.miles - b.miles || a.storeId - b.storeId)[0]!;
    chosen.push(best.storeId);
    for (const productId of byStore.get(best.storeId)!.keys()) uncovered.delete(productId);
  }

  // Each item at the cheapest chosen store that has it (the first chosen, when no price tells them apart).
  const stops = new Map<number, ShoppingStop>();
  const unplaced: ListItem[] = [];
  for (const item of items) {
    const at = chosen
      .map((storeId) => byStore.get(storeId)!.get(item.productId))
      .filter((option): option is StoreOption => option !== undefined)
      .sort((a, b) => (a.priceCents ?? Infinity) - (b.priceCents ?? Infinity) || chosen.indexOf(a.storeId) - chosen.indexOf(b.storeId))[0];
    if (!at) {
      unplaced.push(item);
      continue;
    }
    const stop = stops.get(at.storeId) ?? {
      storeId: at.storeId,
      storeName: at.storeName,
      ...(at.miles !== undefined && { miles: at.miles }),
      lat: at.lat,
      lon: at.lon,
      ...(at.website && { website: at.website }),
      items: [],
      subtotalCents: 0,
      beforeCents: 0,
      unpriced: 0,
    };
    stop.items.push({ ...item, ...(at.priceCents !== undefined && { priceCents: at.priceCents }), otherSize: at.otherSize });
    if (at.priceCents === undefined) stop.unpriced += 1;
    else {
      stop.subtotalCents += at.priceCents;
      if (item.lastPaidCents !== undefined) stop.beforeCents += item.lastPaidCents;
    }
    stops.set(at.storeId, stop);
  }
  return { stops: chosen.flatMap((storeId) => (stops.has(storeId) ? [stops.get(storeId)!] : [])), unplaced };
}

const words = (text: string) => text.toLowerCase().replace(/&/g, ' and ').split(/[^a-z0-9]+/).filter(Boolean);
const FILLER = new Set(['the', 'and', 'co', 'inc', 'llc', 'of']);

/** Whether a bank charge's text is at this store: the first two words of its name (one, for a one-word name), side by side. */
export function chargeAtStore(text: string, storeName: string): boolean {
  const name = words(storeName).filter((word) => !FILLER.has(word)).slice(0, 2);
  if (name.length === 0) return false;
  return ` ${words(text).join(' ')} `.includes(` ${name.join(' ')} `);
}
