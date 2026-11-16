import type { ShopLocalArea } from '../../src/types';

/**
 * OpenStreetMap, free and open, for Shop Local:
 *
 *  - Nominatim finds the shopping area from what the person typed ("Maple
 *    Groves, KS") — only when they ask (Settings › Shop Local › Find), once.
 *  - Overpass lists the shops around that point.
 *
 * Both are used within their usage policies: the app says who it is
 * (User-Agent), never more than one request a second, with timeouts, and the
 * results are kept (stores for 30 days). Only the typed place, or the point
 * and radius, are sent — nothing about purchases.
 */

const USER_AGENT = 'BudgetCalendar/1.0 (self-hosted personal budgeting app)';
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const OVERPASS = 'https://overpass-api.de/api/interpreter';
const TIMEOUT_MS = 60_000;

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export class OsmError extends Error {}

/** One request a second at most, whoever asks. */
function throttled(fetchImpl: FetchLike): FetchLike {
  let last = 0;
  let queue: Promise<unknown> = Promise.resolve();
  return (url, init) => {
    const run = queue.then(async () => {
      const wait = last + 1_000 - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      last = Date.now();
      return fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    });
    queue = run.catch(() => undefined);
    return run;
  };
}

export interface Geocoder {
  locate(query: string): Promise<ShopLocalArea | null>;
}

/** A point to two decimals (about a kilometre): enough to find shops, no more. */
const rounded = (value: number) => Math.round(value * 100) / 100;

export function createNominatim(fetchImpl: FetchLike = fetch): Geocoder {
  const request = throttled(fetchImpl);
  return {
    async locate(query) {
      const url = `${NOMINATIM}?${new URLSearchParams({ q: query, format: 'jsonv2', limit: '1', countrycodes: 'us', addressdetails: '1' })}`;
      let response: Response;
      try {
        response = await request(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
      } catch {
        throw new OsmError('Could not reach OpenStreetMap to find that place. Check the network connection.');
      }
      if (!response.ok) throw new OsmError('OpenStreetMap could not look that place up just now. Try again in a minute.');
      const [place] = (await response.json()) as { lat: string; lon: string; display_name: string; address?: Record<string, string> }[];
      if (!place) return null;
      const lat = Number(place.lat);
      const lon = Number(place.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
      const city = place.address?.city ?? place.address?.town ?? place.address?.village ?? place.address?.hamlet;
      const state = place.address?.state;
      return { query, label: place.display_name.slice(0, 200), ...(city && { city }), ...(state && { state }), lat: rounded(lat), lon: rounded(lon) };
    },
  };
}

export interface OsmStore {
  osmId: string;
  name: string;
  shopType?: string;
  brand?: string;
  brandWikidata?: string;
  operator?: string;
  street?: string;
  city?: string;
  state?: string;
  postcode?: string;
  website?: string;
  phone?: string;
  lat: number;
  lon: number;
}

export interface StoreDirectory {
  storesNear(lat: number, lon: number, radiusMiles: number): Promise<OsmStore[]>;
}

/** Shops that sell services, not things to buy: no product of a receipt is there. */
const NOT_GOODS = new Set([
  'hairdresser', 'beauty', 'massage', 'tattoo', 'laundry', 'dry_cleaning', 'funeral_directors', 'travel_agency', 'estate_agent', 'money_lender',
  'car_repair', 'car', 'motorcycle_repair', 'tyres', 'mobile_phone', 'telecommunication', 'insurance', 'storage_rental', 'vacant', 'tailor', 'copyshop',
]);

const METERS_PER_MILE = 1_609.344;

export function createOverpass(fetchImpl: FetchLike = fetch): StoreDirectory {
  const request = throttled(fetchImpl);
  return {
    async storesNear(lat, lon, radiusMiles) {
      const meters = Math.round(radiusMiles * METERS_PER_MILE);
      const query = `[out:json][timeout:60];nwr["shop"]["name"](around:${meters},${lat},${lon});out center tags 8000;`;
      let response: Response;
      try {
        response = await request(OVERPASS, {
          method: 'POST',
          headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ data: query }).toString(),
        });
      } catch {
        throw new OsmError('Could not reach OpenStreetMap for the shops near you. Check the network connection.');
      }
      if (!response.ok) throw new OsmError('OpenStreetMap is busy just now; the shops near you will be looked up again later.');
      const { elements = [] } = (await response.json()) as {
        elements?: { type: string; id: number; lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }[];
      };
      return elements.flatMap((element): OsmStore[] => {
        const tags = element.tags ?? {};
        const point = element.center ?? (element.lat !== undefined && element.lon !== undefined ? { lat: element.lat, lon: element.lon } : null);
        if (!tags.name || !point || NOT_GOODS.has(tags.shop ?? '')) return [];
        const street = [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' ');
        const website = tags.website ?? tags['contact:website'];
        const phone = tags.phone ?? tags['contact:phone'];
        return [
          {
            osmId: `${element.type}/${element.id}`,
            name: tags.name.slice(0, 200),
            ...(tags.shop && { shopType: tags.shop }),
            ...(tags.brand && { brand: tags.brand }),
            ...(tags['brand:wikidata'] && { brandWikidata: tags['brand:wikidata'] }),
            ...(tags.operator && { operator: tags.operator }),
            ...(street && { street }),
            ...(tags['addr:city'] && { city: tags['addr:city'] }),
            ...(tags['addr:state'] && { state: tags['addr:state'] }),
            ...(tags['addr:postcode'] && { postcode: tags['addr:postcode'] }),
            ...(website && /^https?:\/\//i.test(website) && { website }),
            ...(phone && { phone }),
            lat: point.lat,
            lon: point.lon,
          },
        ];
      });
    },
  };
}
