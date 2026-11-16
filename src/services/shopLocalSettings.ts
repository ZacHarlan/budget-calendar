import type { AppSettings, PriceTolerance, ShopLocalSettings } from '../types';

/**
 * Shop Local's settings and their defaults: off until turned on, a 25-mile
 * radius, local prices up to 10% dearer, equivalents shown apart, national
 * chains left out, lookups in the background up to 30 a month.
 */
export const DEFAULT_SHOP_LOCAL: ShopLocalSettings = {
  enabled: false,
  radiusMiles: 25,
  priceTolerance: '10',
  includeEquivalents: true,
  includeChains: false,
  autoResearch: true,
  emailDeals: true,
  monthlyLookups: 30,
};

export const RADIUS_CHOICES = [5, 10, 25, 50] as const;
export const MAX_MONTHLY_LOOKUPS = 500;

export const TOLERANCES: { id: PriceTolerance; label: string }[] = [
  { id: 'cheaper', label: 'Only when cheaper' },
  { id: '5', label: 'Up to 5% more' },
  { id: '10', label: 'Up to 10% more' },
  { id: '20', label: 'Up to 20% more' },
  { id: 'any', label: 'Any price' },
];

/** The settings in effect: what was saved over the defaults. */
export const shopLocalOf = (settings: AppSettings): ShopLocalSettings => ({ ...DEFAULT_SHOP_LOCAL, ...settings.shopLocal });

const EARTH_MILES = 3958.8;
const radians = (degrees: number) => (degrees * Math.PI) / 180;

/** Miles between two points, as the crow flies (haversine). */
export function milesBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const dLat = radians(b.lat - a.lat);
  const dLon = radians(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_MILES * Math.asin(Math.min(1, Math.sqrt(h)));
}
