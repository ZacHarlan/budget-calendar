import type { ListingAvailability, MatchTier, Product, SizeUnit } from '../types';
import { parseAmountToCents } from './amountParse';
import { baseSizeOf, identityWords, sizeFromName, words } from './products';

/**
 * How close a store's listing is to a product the household buys (Shop
 * Local), judged in code from what the store's PAGE says — never from a
 * search result alone, and never because names look alike:
 *
 *  - exact: the barcode is on the page (and nothing contradicts it), or the
 *    page shows the same brand, size and variant with the product's words;
 *  - strong: the same brand and the product's words, the size not contradicted
 *    but not confirmed either;
 *  - equivalent: another brand (or another size) of the same kind of thing;
 *  - possible: anything weaker, and anything whose page couldn't be read.
 *
 * Availability is what the page states: in stock only when it says so (or its
 * product data does), out of stock likewise; listed when the page shows the
 * product without saying; possibly carried when the page couldn't be read.
 * A price counts only when the page shows it — a price the search reported
 * but the page doesn't show is not a price. PRICE_FRESH_DAYS later it's stale.
 */

type Availability = ListingAvailability;

const PRICE_FRESH_DAYS = 14;
/** Share of the product's words a title must have for a strong or exact match. */
const STRONG_WORDS = 0.6;
const EQUIVALENT_WORDS = 0.5;
/** Without a brand to go on, nearly all the words. */
const SURE_WORDS = 0.8;

/**
 * Words that pick one variant of a product (flavour, scent, life stage, kind):
 * a page naming one the product doesn't have is another variant ("Salmon &
 * Rice" is not "Chicken & Rice"). A product word the page leaves out is not a
 * conflict — titles often drop "Adult".
 */
const VARIANT_WORDS = new Set([
  'chicken', 'beef', 'salmon', 'lamb', 'turkey', 'fish', 'duck', 'pork', 'venison', 'tuna', 'whitefish', 'bison',
  'original', 'unscented', 'lavender', 'vanilla', 'chocolate', 'strawberry', 'mint', 'peppermint', 'lemon', 'lime', 'orange', 'cherry', 'grape', 'apple', 'berry', 'coconut',
  'regular', 'light', 'lite', 'diet', 'decaf', 'sensitive', 'puppy', 'adult', 'senior', 'kitten', 'spicy', 'mild', 'hot', 'sweet', 'salted', 'unsalted', 'whole', 'skim', 'organic',
]);

/** What a store's page said, read by the server (server/shopLocal/pageCheck.ts). */
export interface PageFacts {
  /** The page's visible text, lower-cased, spaces collapsed. */
  text: string;
  /** schema.org Product data on the page. */
  products: { name?: string; brand?: string; gtins: string[]; priceCents?: number; availability?: 'in-stock' | 'out-of-stock' | 'other' }[];
}

interface ListingJudgement {
  tier: MatchTier;
  availability: Availability;
  /** The price, only when the page shows it. */
  priceCents?: number;
  evidence: {
    /** The page was read (else nothing on it could be checked). */
    pageRead: boolean;
    /** The product shows on the page at all. */
    onPage: boolean;
    code: boolean;
    brand: 'same' | 'different' | 'unknown';
    size: 'same' | 'different' | 'unknown';
    variant: 'same' | 'different' | 'unknown';
    /** Share of the product's words in the title (0–1). */
    words: number;
    price: boolean;
    /** The same product in another package size (brand, variant and words agree; only the size differs) — compared per unit. */
    otherSize: boolean;
    /** The listing's package, as its title gives it. */
    listingSize?: { sizeValue?: number; sizeUnit?: SizeUnit; packCount?: number };
  };
}

const NEGATIVE_STOCK = /\b(out of stock|sold out|not in stock|currently unavailable|no longer available|discontinued)\b/;
const POSITIVE_STOCK = /\bin stock\b/;

/** The barcode's usual printed forms: UPC-A (12), EAN-13 (13), GTIN-14. */
const codeForms = (gtin: string) => [gtin, gtin.replace(/^0+(?=\d{13}$)/, ''), gtin.replace(/^0+(?=\d{12}$)/, '')];

export function judgeListing(product: Product, listing: { title: string; priceText?: string }, page: PageFacts | null): ListingJudgement {
  const data = page?.products.find((item) => item.name) ?? page?.products[0];
  const title = data?.name ?? listing.title;
  const titleWords = new Set(words(`${title} ${data?.brand ?? ''}`));

  const mine = identityWords(`${product.name} ${product.variant ?? ''}`, product.brand);
  const share = mine.length === 0 ? 0 : mine.filter((word) => titleWords.has(word)).length / mine.length;
  // A title often leaves the brand out: only the page's own product data naming another brand makes it different.
  const brandWords = words(product.brand ?? '');
  const brand =
    brandWords.length > 0 && brandWords.every((word) => titleWords.has(word))
      ? 'same'
      : brandWords.length > 0 && data?.brand && !brandWords.every((word) => words(data.brand!).includes(word))
        ? 'different'
        : 'unknown';

  const theirs = sizeFromName(title);
  const mySize = product.sizeValue !== undefined && product.sizeUnit ? baseSizeOf(product.sizeValue, product.sizeUnit) : null;
  const theirSize = theirs.sizeValue !== undefined && theirs.sizeUnit ? baseSizeOf(theirs.sizeValue, theirs.sizeUnit) : null;
  const packsDiffer = product.packCount !== undefined && theirs.packCount !== undefined && product.packCount !== theirs.packCount;
  const size =
    packsDiffer || (mySize && theirSize && (mySize.dimension !== theirSize.dimension || Math.abs(mySize.amount - theirSize.amount) > mySize.amount * 0.02))
      ? 'different'
      : mySize && theirSize
        ? 'same'
        : 'unknown';
  const variantWords = words(product.variant ?? '');
  const mineAll = new Set(words(`${product.name} ${product.variant ?? ''}`));
  const conflict = [...titleWords].some((word) => VARIANT_WORDS.has(word) && !mineAll.has(word));
  const variant = conflict ? 'different' : variantWords.length > 0 && variantWords.every((word) => titleWords.has(word)) ? 'same' : 'unknown';

  // On the page at all: its product data, or most of the title's words in its text.
  const pageWords = page ? new Set(words(page.text)) : new Set<string>();
  const listed = words(listing.title);
  const onPage = page !== null && (page.products.length > 0 || (listed.length > 0 && listed.filter((word) => pageWords.has(word)).length / listed.length >= 0.7));
  const code =
    page !== null &&
    product.gtin !== undefined &&
    (page.products.some((item) => item.gtins.some((gtin) => gtin.padStart(14, '0') === product.gtin)) || codeForms(product.gtin).some((form) => page.text.includes(form)));

  let tier: MatchTier;
  if (!onPage) tier = 'possible';
  else if (code && size !== 'different' && variant !== 'different') tier = 'exact';
  else if (brand === 'same' && size === 'same' && variant !== 'different' && (variantWords.length === 0 || variant === 'same') && share >= STRONG_WORDS) tier = 'exact';
  // Strong: the product's words and nothing contradicting — its brand shown; or, without one, nearly all its words with its size
  // confirmed, or with nothing more to check (a product known only by its name, like "Whole Bean Coffee").
  else if (
    size !== 'different' &&
    variant !== 'different' &&
    share >= STRONG_WORDS &&
    (brand === 'same' || (brand === 'unknown' && share >= SURE_WORDS && (size === 'same' || (!mySize && brandWords.length === 0))))
  )
    tier = 'strong';
  else if (share >= EQUIVALENT_WORDS) tier = 'equivalent';
  else tier = 'possible';

  const stated = data?.availability;
  const text = page?.text ?? '';
  const availability: Availability = !page
    ? 'possibly'
    : stated === 'in-stock'
      ? 'in-stock'
      : stated === 'out-of-stock' || NEGATIVE_STOCK.test(text)
        ? 'out-of-stock'
        : POSITIVE_STOCK.test(text)
          ? 'in-stock'
          : onPage
            ? 'listed'
            : 'unknown';

  // The page's own price data first; else the reported price, only when the page shows it.
  const reported = listing.priceText ? parseAmountToCents(listing.priceText.replace(/[^\d.,()$-]/g, '')) : null;
  const shown = reported !== null && reported > 0 && page !== null && page.text.includes((reported / 100).toFixed(2));
  const priceCents = data?.priceCents ?? (shown ? reported : undefined);

  return {
    tier,
    availability,
    ...(priceCents !== undefined && priceCents !== null && { priceCents }),
    evidence: {
      pageRead: page !== null,
      onPage,
      code,
      brand,
      size,
      variant,
      words: Math.round(share * 100) / 100,
      price: priceCents !== undefined && priceCents !== null,
      otherSize: onPage && size === 'different' && brand === 'same' && variant !== 'different' && share >= STRONG_WORDS,
      ...((theirs.sizeValue !== undefined || theirs.packCount !== undefined) && { listingSize: theirs }),
    },
  };
}

/** A checked price older than PRICE_FRESH_DAYS is stale: shown as such, and left out of savings. */
export const isStale = (checkedAt: string, now: number) => now - Date.parse(checkedAt) > PRICE_FRESH_DAYS * 86_400_000;
