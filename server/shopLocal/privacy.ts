import type { Product, ShopLocalSettings } from '../../src/types';

/**
 * What a Shop Local lookup may send out — and nothing else. A product lookup
 * goes to a web search (Claude's, with the user's Anthropic key) and from
 * there to search engines and store websites, so it carries only what
 * identifies the PRODUCT and roughly WHERE to look:
 *
 *  - the product: name, brand, variant, package size, pack count, barcode;
 *  - the area: town and state (never the point, never an address), the radius;
 *  - whether national chains count.
 *
 * Never: what was paid, when or where it was bought, how often, receipts,
 * Amazon's ids, the household's accounts or names. The PRIVACY test in
 * tests/server/shopLocal.test.ts holds every lookup to this.
 */
export interface ResearchQuery {
  product: { name: string; brand?: string; variant?: string; size?: string; packCount?: number; gtin?: string };
  area: { city?: string; state?: string };
  radiusMiles: number;
  includeChains: boolean;
}

export function researchQuery(product: Product, settings: ShopLocalSettings): ResearchQuery | null {
  const area = settings.area;
  if (!area) return null;
  const size = product.sizeValue !== undefined && product.sizeUnit ? `${product.sizeValue} ${product.sizeUnit}` : undefined;
  // The town and state as OpenStreetMap named them; the first part of the label when it didn't.
  const city = area.city ?? area.label.split(',')[0]?.trim();
  return {
    product: {
      name: product.name,
      ...(product.brand && { brand: product.brand }),
      ...(product.variant && { variant: product.variant }),
      ...(size && { size }),
      ...(product.packCount && { packCount: product.packCount }),
      ...(product.gtin && { gtin: product.gtin }),
    },
    area: { ...(city && { city }), ...(area.state && { state: area.state }) },
    radiusMiles: settings.radiusMiles,
    includeChains: settings.includeChains,
  };
}
