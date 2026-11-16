import type { ListingAvailability, MatchTier, RetailerKind, StoreOwnership } from '../../types';

/** How Shop Local's grades and kinds read on the page — plainly, never claiming more than the evidence. */

export const TIER_LABEL: Record<MatchTier, string> = {
  exact: 'Exact match',
  strong: 'Strong match',
  equivalent: 'Equivalent',
  possible: 'Possible match',
};

export const AVAILABILITY_LABEL: Record<ListingAvailability, string> = {
  'in-stock': 'In stock (the store’s page says so)',
  listed: 'Listed online — stock not confirmed',
  possibly: 'Possibly carried',
  'out-of-stock': 'Out of stock',
  unknown: 'Stock unknown',
};

export const OWNERSHIP_LABEL: Record<StoreOwnership, string> = {
  independent: 'Locally owned',
  'local-chain': 'Local multi-store business',
  regional: 'Regional chain',
  national: 'National chain',
  unknown: 'Ownership unknown',
};

export const RETAILER_LABEL: Record<RetailerKind, string> = {
  amazon: 'Amazon',
  walmart: 'Walmart',
  target: 'Target',
  national: 'Other national chains',
  regional: 'Regional chains',
  local: 'Locally owned',
  unknown: 'Ownership unknown',
};

/** A map of where a store is (OpenStreetMap). */
export const mapLink = (lat: number, lon: number) => `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=17/${lat}/${lon}`;
