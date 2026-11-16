import type { ReceiptItem, ReceiptProduct, SizeUnit } from '../types';

/**
 * Products from receipts (Shop Local): the pure parts, shared by the server
 * (which links receipt lines to products) and the page.
 *
 *  - `gtin14`: a printed UPC/EAN, kept only when its GS1 check digit is right
 *    — so a misread, or a number the model made up, is dropped rather than
 *    trusted.
 *  - `productKeys`: how a line finds its product again on another receipt,
 *    strongest first: the barcode; the store's own item number (at that
 *    store); brand + name + size + pack. Names are compared as a set of words
 *    (order, case, punctuation and size words don't matter), sizes in one
 *    base unit to 3 significant figures (16 oz is 1 lb), so the same product
 *    read a little differently is still one product — but a different size
 *    is a different product.
 *  - `netLineAmounts`: what each line cost after the discounts printed for it.
 */

export const SIZE_UNITS = ['oz', 'lb', 'g', 'kg', 'fl oz', 'ml', 'l', 'gal', 'qt', 'pt', 'ct', 'ft', 'sq ft'] as const satisfies readonly SizeUnit[];

type Dimension = 'weight' | 'volume' | 'count' | 'length' | 'area';

/** Each unit in its dimension's base: grams, millilitres, items, feet, square feet. */
const BASE: Record<SizeUnit, { dimension: Dimension; factor: number }> = {
  oz: { dimension: 'weight', factor: 28.349523125 },
  lb: { dimension: 'weight', factor: 453.59237 },
  g: { dimension: 'weight', factor: 1 },
  kg: { dimension: 'weight', factor: 1000 },
  'fl oz': { dimension: 'volume', factor: 29.5735295625 },
  ml: { dimension: 'volume', factor: 1 },
  l: { dimension: 'volume', factor: 1000 },
  gal: { dimension: 'volume', factor: 3785.411784 },
  qt: { dimension: 'volume', factor: 946.352946 },
  pt: { dimension: 'volume', factor: 473.176473 },
  ct: { dimension: 'count', factor: 1 },
  ft: { dimension: 'length', factor: 1 },
  'sq ft': { dimension: 'area', factor: 1 },
};

/** A size in its dimension's base unit (grams, millilitres, items, feet, square feet). */
export function baseSizeOf(value: number, unit: SizeUnit): { dimension: Dimension; amount: number } {
  const { dimension, factor } = BASE[unit];
  return { dimension, amount: value * factor };
}

/** A printed UPC-A, EAN-13, EAN-8 or GTIN-14 as 14 digits — or null when it isn't one (wrong length, or a wrong check digit). */
export function gtin14(code: string): string | null {
  const digits = code.replace(/[\s-]/g, '');
  if (!/^\d+$/.test(digits) || ![8, 12, 13, 14].includes(digits.length)) return null;
  const padded = digits.padStart(14, '0');
  // GS1: from the digit left of the check digit, weights 3, 1, 3, 1…
  let sum = 0;
  for (let i = 0; i < 13; i += 1) sum += Number(padded[i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(padded[13]) ? padded : null;
}

const STOP_WORDS = new Set(['and', 'the', 'with', 'for', 'of', 'a', 'an', 'in']);
const SIZE_WORDS = new Set(['oz', 'lb', 'lbs', 'g', 'gr', 'kg', 'ml', 'l', 'ltr', 'ct', 'count', 'pk', 'pack', 'fl', 'gal', 'qt', 'pt', 'ft', 'sq', 'ea', 'each']);
const SIZE_TOKEN = /^\d+(oz|lb|lbs|g|kg|ml|l|ct|pk|ft)?$/;

/** Lower-case words, accents and punctuation gone ("&" is "and"). */
export function words(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** The words that say what a product is: no filler, no sizes, not the brand; sorted, each once. */
export function identityWords(text: string, brand: string | undefined): string[] {
  const brandWords = new Set(words(brand ?? ''));
  return [...new Set(words(text).filter((word) => !STOP_WORDS.has(word) && !SIZE_WORDS.has(word) && !SIZE_TOKEN.test(word) && !brandWords.has(word)))].sort();
}

/** A store, for item numbers: its first real word ("Costco Wholesale #123" → "costco"). */
function storeOf(merchant: string | undefined): string | null {
  return words(merchant ?? '').find((word) => !STOP_WORDS.has(word) && !/^\d+$/.test(word)) ?? null;
}

const threeFigures = (amount: number) => String(Number(amount.toPrecision(3)));

/** Units as product names write them; the order matters ("fl oz" before "oz"). */
const NAMED_SIZES: [RegExp, SizeUnit][] = [
  [/(\d+(?:\.\d+)?)\s*-?\s*(?:fl\.?\s*oz|fluid\s+ounces?)\b/gi, 'fl oz'],
  [/(\d+(?:\.\d+)?)\s*-?\s*(?:lbs?|pounds?)\b/gi, 'lb'],
  [/(\d+(?:\.\d+)?)\s*-?\s*(?:oz|ounces?)\b/gi, 'oz'],
  [/(\d+(?:\.\d+)?)\s*-?\s*(?:kg|kilograms?)\b/gi, 'kg'],
  [/(\d+(?:\.\d+)?)\s*-?\s*grams?\b/gi, 'g'],
  [/(\d+(?:\.\d+)?)\s*-?\s*(?:ml|milliliters?|millilitres?)\b/gi, 'ml'],
  [/(\d+(?:\.\d+)?)\s*-?\s*(?:l|liters?|litres?)\b/gi, 'l'],
  [/(\d+(?:\.\d+)?)\s*-?\s*(?:gal|gallons?)\b/gi, 'gal'],
  [/(\d+)\s*-?\s*(?:count|ct)\b/gi, 'ct'],
];
const PACK = [/\bpack\s+of\s+(\d+)\b/i, /\b(\d+)\s*-?\s*(?:pack|pk)\b/i];

/**
 * A package size and pack count written in a product's name ("… Dog Food, 30
 * lb. Bag", "Pack of 2") — only when the name gives exactly one size, so a
 * name listing several ("16 oz each, 32 oz total") gives none rather than a
 * guess. For names a store wrote itself (Amazon's), not a reading.
 */
export function sizeFromName(name: string): Pick<ReceiptProduct, 'sizeValue' | 'sizeUnit' | 'packCount'> {
  const found: { value: number; unit: SizeUnit }[] = [];
  // Each size found is blanked out, so "16 fl oz" isn't also read as "16 oz".
  let rest = name;
  for (const [pattern, unit] of NAMED_SIZES) {
    rest = rest.replace(pattern, (_, value: string) => {
      found.push({ value: Number(value), unit });
      return ' ';
    });
  }
  const sizes = [...new Map(found.map((size) => [`${size.value}|${size.unit}`, size])).values()].filter((size) => size.value > 0);
  const packMatch = PACK.map((pattern) => pattern.exec(name)).find(Boolean);
  const packCount = packMatch ? Number(packMatch[1]) : undefined;
  return {
    ...(sizes.length === 1 && { sizeValue: sizes[0]!.value, sizeUnit: sizes[0]!.unit }),
    ...(packCount !== undefined && packCount > 1 && packCount <= 1_000 && { packCount }),
  };
}

/**
 * The keys a receipt line's product is found by, strongest first. Lines that
 * share a key are the same product (unless their barcodes differ).
 */
export function productKeys(product: ReceiptProduct, merchant?: string): string[] {
  const keys: string[] = [];
  if (product.gtin) keys.push(`gtin:${product.gtin}`);
  if (product.asin) keys.push(`asin:${product.asin}`);
  const store = storeOf(merchant);
  if (product.itemNumber && store) keys.push(`item:${store}:${product.itemNumber.toUpperCase()}`);
  const what = identityWords(`${product.name} ${product.variant ?? ''}`, product.brand);
  if (what.length > 0) {
    const size =
      product.sizeValue !== undefined && product.sizeUnit
        ? (({ dimension, amount }) => `${dimension}${threeFigures(amount)}`)(baseSizeOf(product.sizeValue, product.sizeUnit))
        : '';
    keys.push(`name:${words(product.brand ?? '').join('-')}|${what.join('-')}|${size}|${product.packCount ?? ''}`);
  }
  return keys;
}

/**
 * What each line cost after the discounts and coupons printed for it: a line
 * that applies to the one above is added to the nearest line above that isn't
 * itself a discount, and counts 0 on its own. A discount with nothing above
 * it keeps its amount.
 */
export function netLineAmounts(items: ReceiptItem[]): number[] {
  const net = items.map((item) => item.amountCents);
  items.forEach((item, index) => {
    if (!item.appliesToPrevious) return;
    let target = index - 1;
    while (target >= 0 && items[target]!.appliesToPrevious) target -= 1;
    if (target < 0) return;
    net[target]! += item.amountCents;
    net[index] = 0;
  });
  return net;
}
