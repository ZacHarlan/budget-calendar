import type { LocalDeal, LocalListing, LocalStore, Product, ShopLocalArea, ShopLocalStatus, ShopLocalSummary, ShoppingListView, StoreOwnership } from '../types';
import { apiRequest } from './http';

/** Shop Local: what it's doing, and what the user asks of it (finding the area, the stores, a lookup). */

export function getShopLocalStatus(): Promise<ShopLocalStatus> {
  return apiRequest('GET', 'shop-local');
}

/** The place OpenStreetMap knows by what was typed — nothing is saved. */
export async function locateShoppingArea(query: string): Promise<ShopLocalArea> {
  return (await apiRequest<{ area: ShopLocalArea }>('POST', 'shop-local/locate', { query })).area;
}

export function refreshShopLocalStores(): Promise<ShopLocalStatus> {
  return apiRequest('POST', 'shop-local/stores/refresh');
}

/** Runs what's due now (stores, then lookups within the month's cap). */
export function runShopLocal(): Promise<ShopLocalStatus> {
  return apiRequest('POST', 'shop-local/run');
}

/** The Local Shopping Opportunities figures for a period (read only). */
export function getShopLocalSummary(from: string, to: string): Promise<ShopLocalSummary> {
  return apiRequest('GET', `shop-local/summary?from=${from}&to=${to}`);
}

/** Every listing found for a product, best first, as its page was checked. */
export function getProductListings(productId: number): Promise<{ product: Product; listings: LocalListing[] }> {
  return apiRequest('GET', `shop-local/products/${productId}`);
}

export type LocalBusiness = LocalStore & { products: number; pricedProducts: number; yearCents: number };

export async function getLocalBusinesses(): Promise<LocalBusiness[]> {
  return (await apiRequest<{ businesses: LocalBusiness[] }>('GET', 'shop-local/businesses')).businesses;
}

export async function getShopLocalTrend(): Promise<{ month: string; analyzedCents: number; potentialLocalCents: number; actualLocalCents: number }[]> {
  return (await apiRequest<{ months: { month: string; analyzedCents: number; potentialLocalCents: number; actualLocalCents: number }[] }>('GET', 'shop-local/trend')).months;
}

/** The user's say-so about who owns a store. */
export async function setStoreOwnership(storeId: number, ownership: StoreOwnership): Promise<void> {
  await apiRequest('POST', `shop-local/stores/${storeId}/ownership`, { ownership });
}

/** "Look it up": this product goes first in the next lookups. */
export function requestProductLookup(productId: number): Promise<ShopLocalStatus> {
  return apiRequest('POST', `shop-local/research/${productId}`);
}

/** The local shopping list: stops, "did you buy it there?", and what was bought. */
export function getShoppingList(): Promise<ShoppingListView> {
  return apiRequest('GET', 'shop-local/list');
}

/** Bought regularly, due within a week, and cheaper at a local store than last time (reads only). */
export function getComingUpDeals(): Promise<{ deals: LocalDeal[] }> {
  return apiRequest('GET', 'shop-local/coming-up');
}

export function addToShoppingList(productId: number): Promise<ShoppingListView> {
  return apiRequest('POST', 'shop-local/list', { productId });
}

/** The user says they bought it (at the stop it was on). */
export function markShoppingBought(itemId: number, storeId: number | null): Promise<ShoppingListView> {
  return apiRequest('POST', `shop-local/list/${itemId}/bought`, { storeId });
}

export function removeFromShoppingList(itemId: number): Promise<ShoppingListView> {
  return apiRequest('POST', `shop-local/list/${itemId}/remove`);
}

/** "Did you buy it there?" — yes or no, about one charge. */
export function answerShoppingSuggestion(itemId: number, transactionId: number, yes: boolean, storeId: number): Promise<ShoppingListView> {
  return apiRequest('POST', `shop-local/list/${itemId}/answer`, { transactionId, yes, storeId });
}

export async function setProductFeedback(productId: number, say: { saved?: boolean; dismissed?: boolean }): Promise<void> {
  await apiRequest('POST', `shop-local/products/${productId}/feedback`, say);
}

/** "Not the same product" (or count it again). */
export async function flagListing(listingId: number, flagged: boolean): Promise<void> {
  await apiRequest('POST', `shop-local/listings/${listingId}/flag`, { flagged });
}
