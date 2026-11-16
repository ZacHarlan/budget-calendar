import type { StoreOwnership } from '../types';

/**
 * Who owns a store (Shop Local), only on evidence:
 *
 *  - the user's say-so wins, always;
 *  - OpenStreetMap's brand tag (or a name that IS a well-known national
 *    chain's) makes it a chain: national when on NATIONAL_CHAINS, else a
 *    regional chain — and a page claiming "family owned" doesn't undo that (a
 *    franchise is still the chain's store);
 *  - a sentence on the store's own page saying it is locally, family or
 *    independently owned — read by the app on that page, not just reported by
 *    a search — makes it independent;
 *  - anything else is unknown. Never "local" because nothing says otherwise.
 *
 * Cooperatives (Ace Hardware, True Value…) are stores mostly owned by local
 * people under a shared name: unknown, with that said, unless the store's own
 * page or the user says.
 */


export interface OwnershipEvidence {
  source: 'user' | 'map' | 'page';
  /** What it rests on, said plainly. */
  detail: string;
  url?: string;
  quote?: string;
  checkedAt?: string;
}

/** National retail chains (lower case, as OpenStreetMap or a sign writes them). */
const NATIONAL_CHAINS = new Set([
  'walmart', 'walmart supercenter', 'walmart neighborhood market', 'target', 'costco', 'costco wholesale', "sam's club", "bj's wholesale club", 'kroger', 'safeway', 'albertsons',
  'aldi', 'lidl', "trader joe's", 'whole foods market', 'publix', 'meijer', 'h-e-b', 'the home depot', 'home depot', "lowe's", 'menards', 'harbor freight tools', 'tractor supply company',
  'tractor supply', 'petco', 'petsmart', 'walgreens', 'cvs pharmacy', 'cvs', 'rite aid', 'dollar general', 'dollar tree', 'family dollar', 'five below', 'big lots', 'best buy',
  'gamestop', 'staples', 'office depot', 'officemax', "kohl's", 'jcpenney', "macy's", 't.j. maxx', 'tj maxx', 'marshalls', 'homegoods', 'ross dress for less', 'ross', 'burlington',
  'old navy', 'gap', 'michaels', 'hobby lobby', 'joann', 'ulta beauty', 'sephora', 'bath & body works', 'autozone', "o'reilly auto parts", 'advance auto parts', "dick's sporting goods",
  'academy sports + outdoors', 'bass pro shops', "cabela's", 'rei', 'barnes & noble', 'ikea', 'at home', 'world market', 'pier 1', 'container store', 'the container store',
  'sally beauty', 'guitar center', 'pet supplies plus', 'petland', 'dillard\'s', 'nordstrom', 'nordstrom rack', 'foot locker', 'famous footwear', 'shoe carnival', 'kirkland\'s',
]);

/** Cooperatives: a shared name over stores mostly owned locally. */
const COOPERATIVES = new Set(['ace hardware', 'true value', 'do it best', 'napa auto parts', 'carquest auto parts', 'hardware hank']);

const key = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');

/** A store or receipt name that is a national chain's ("WALMART SUPERCENTER #1234" → walmart). */
export function nationalChainOf(name: string): string | null {
  const plain = key(name).replace(/[#*]?\s*\d+$/, '').replace(/\s+(store|supercenter|superstore)$/, '').trim();
  if (NATIONAL_CHAINS.has(plain)) return plain;
  const first = [...NATIONAL_CHAINS].find((chain) => plain.startsWith(`${chain} `) || plain === chain);
  return first ?? null;
}

/** What OpenStreetMap says: a chain, a cooperative's member, or nothing. */
export function ownershipFromMap(store: { name: string; brand?: string | null; brandWikidata?: string | null }): { ownership: StoreOwnership; evidence: OwnershipEvidence } | null {
  const brand = store.brand ? key(store.brand) : null;
  const name = key(store.name);
  for (const candidate of [brand, name]) {
    if (candidate && COOPERATIVES.has(candidate)) {
      return { ownership: 'unknown', evidence: { source: 'map', detail: `Part of ${store.brand ?? store.name}, a cooperative: its stores are mostly owned locally, but not all.` } };
    }
  }
  if (brand) {
    return NATIONAL_CHAINS.has(brand)
      ? { ownership: 'national', evidence: { source: 'map', detail: `OpenStreetMap lists it as a ${store.brand} store, a national chain.` } }
      : { ownership: 'regional', evidence: { source: 'map', detail: `OpenStreetMap lists it as part of the ${store.brand} chain.` } };
  }
  if (NATIONAL_CHAINS.has(name)) return { ownership: 'national', evidence: { source: 'map', detail: `${store.name} is a national chain.` } };
  return null;
}

/** Whether a page's sentence says the store is owned locally. */
export const claimsLocalOwnership = (quote: string) => /\b(locally|family|independently)[\s-]+(owned|operated)\b|\bindependent(ly)? (store|shop|business|retailer)\b|\blocal(ly)? owned\b/i.test(quote);

type Judged = { ownership: StoreOwnership; evidence: OwnershipEvidence };

/**
 * Whether new evidence replaces what a store has: the user's say-so beats
 * everything and nothing beats it; the map's chain beats a page's claim; a
 * page's claim beats the map's "unknown" (a cooperative's member) and an
 * older claim — and the map's "unknown" never wipes out a page's claim.
 */
export function replaces(next: Judged, current: Judged | null | undefined): boolean {
  if (!current) return true;
  if (next.evidence.source === 'user') return true;
  if (current.evidence.source === 'user') return false;
  if (next.evidence.source === 'map') return next.ownership !== 'unknown' || current.evidence.source === 'map';
  return current.evidence.source === 'page' || current.ownership === 'unknown';
}
