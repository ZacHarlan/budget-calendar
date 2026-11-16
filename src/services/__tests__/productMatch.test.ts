import { describe, expect, test } from 'vitest';
import type { Product } from '../../types';
import { isStale, judgeListing, type PageFacts } from '../productMatch';

const PRO_PLAN: Product = { id: 1, name: 'Pro Plan Adult Dog Food', brand: 'Purina', variant: 'Chicken & Rice', sizeValue: 30, sizeUnit: 'lb', gtin: '00036000291452', editedByUser: false, purchaseCount: 3 };
const page = (text: string, products: PageFacts['products'] = []): PageFacts => ({ text: text.toLowerCase(), products });
const TITLE = 'Purina Pro Plan Adult Chicken & Rice Formula Dry Dog Food, 30 lb';

describe('how close a listing is (judged from the page)', () => {
  test('the barcode on the page: exact', () => {
    const judged = judgeListing(PRO_PLAN, { title: TITLE }, page(`${TITLE} UPC 036000291452 $67.99 add to cart`));
    expect(judged).toMatchObject({ tier: 'exact', evidence: { code: true, size: 'same', pageRead: true, onPage: true } });
  });

  test('the same brand, size and flavour on the page, no barcode: exact; the brand left out of the title: strong at best', () => {
    expect(judgeListing({ ...PRO_PLAN, gtin: undefined }, { title: TITLE }, page(TITLE)).tier).toBe('exact');
    const noBrand = 'Pro Plan Adult Chicken & Rice Dog Food 30 lb';
    expect(judgeListing({ ...PRO_PLAN, gtin: undefined }, { title: noBrand }, page(noBrand))).toMatchObject({ tier: 'strong', evidence: { brand: 'unknown' } });
  });

  test('a product known only by its name: all its words on the page is a strong match — a product with a size needs the size shown', () => {
    const coffee: Product = { id: 2, name: 'Whole Bean Coffee', editedByUser: false, purchaseCount: 2 };
    expect(judgeListing(coffee, { title: 'Whole Bean Coffee' }, page('Whole Bean Coffee $11.99')).tier).toBe('strong');
    expect(judgeListing({ ...coffee, sizeValue: 12, sizeUnit: 'oz' }, { title: 'Whole Bean Coffee' }, page('Whole Bean Coffee')).tier).toBe('equivalent');
  });

  test('similar names are not the same product: another size, flavour or brand is at most an equivalent', () => {
    const smaller = 'Purina Pro Plan Adult Chicken & Rice Dog Food, 18 lb';
    // The same product in another bag: an equivalent, flagged so its price can be compared per pound.
    expect(judgeListing(PRO_PLAN, { title: smaller }, page(smaller))).toMatchObject({ tier: 'equivalent', evidence: { size: 'different', otherSize: true, listingSize: { sizeValue: 18, sizeUnit: 'lb' } } });
    const salmon = 'Purina Pro Plan Adult Salmon & Rice Dog Food, 30 lb';
    expect(judgeListing(PRO_PLAN, { title: salmon }, page(salmon))).toMatchObject({ tier: 'equivalent', evidence: { variant: 'different', otherSize: false } });
    const other = 'Contoso Naturals Adult Chicken & Brown Rice Dog Food 30 lb';
    expect(judgeListing(PRO_PLAN, { title: other }, page(other, [{ name: other, brand: 'Contoso Naturals', gtins: [] }]))).toMatchObject({ tier: 'equivalent', evidence: { brand: 'different' } });
    // A barcode on the page doesn't make a different size the same product.
    expect(judgeListing(PRO_PLAN, { title: smaller }, page(`${smaller} 036000291452`)).tier).toBe('equivalent');
  });

  test('a page that couldn’t be read, or doesn’t show the product, is a possible match at most — never in stock', () => {
    expect(judgeListing(PRO_PLAN, { title: TITLE, priceText: '$67.99' }, null)).toEqual({
      tier: 'possible',
      availability: 'possibly',
      evidence: { pageRead: false, onPage: false, code: false, brand: 'same', size: 'same', variant: 'same', words: 1, price: false, otherSize: false, listingSize: { sizeValue: 30, sizeUnit: 'lb' } },
    });
    expect(judgeListing(PRO_PLAN, { title: TITLE }, page('Welcome to our store. Hours: 9 to 5. In stock: everything you need!'))).toMatchObject({ tier: 'possible' });
  });

  test('stock only when the page says it; a page that shows the product without saying is "listed"', () => {
    expect(judgeListing(PRO_PLAN, { title: TITLE }, page(`${TITLE} in stock`)).availability).toBe('in-stock');
    expect(judgeListing(PRO_PLAN, { title: TITLE }, page(`${TITLE} not in stock`)).availability).toBe('out-of-stock');
    expect(judgeListing(PRO_PLAN, { title: TITLE }, page(`${TITLE} sold out`)).availability).toBe('out-of-stock');
    expect(judgeListing(PRO_PLAN, { title: TITLE }, page(`${TITLE} add to cart`)).availability).toBe('listed');
    // The page's product data outranks its text.
    expect(judgeListing(PRO_PLAN, { title: TITLE }, page(`${TITLE} out of stock elsewhere`, [{ name: TITLE, gtins: [], availability: 'in-stock' }])).availability).toBe('in-stock');
  });

  test('a price counts only when the page shows it; the page’s own product data first', () => {
    expect(judgeListing(PRO_PLAN, { title: TITLE, priceText: '$67.99' }, page(`${TITLE} $67.99`)).priceCents).toBe(6_799);
    expect(judgeListing(PRO_PLAN, { title: TITLE, priceText: '$67.99' }, page(`${TITLE} call for price`)).priceCents).toBeUndefined();
    expect(judgeListing(PRO_PLAN, { title: TITLE, priceText: '$67.99' }, page(TITLE, [{ name: TITLE, gtins: ['036000291452'], priceCents: 6_499 }]))).toMatchObject({ priceCents: 6_499, tier: 'exact' });
  });

  test('a checked price goes stale after two weeks', () => {
    const now = Date.parse('2026-10-17T12:00:00Z');
    expect(isStale('2026-10-10T12:00:00Z', now)).toBe(false);
    expect(isStale('2026-10-02T12:00:00Z', now)).toBe(true);
  });
});
