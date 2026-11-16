import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { type IncomingMessage, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { PageFacts } from '../../src/services/productMatch';
import { parseAmountToCents } from '../../src/services/amountParse';

/**
 * Reads a store's page itself (Shop Local step 4), so a listing is judged on
 * what the page says — not on what a search said it says.
 *
 * The addresses come from a web search, so they are treated as untrusted:
 *  - only http(s) on the standard ports, no credentials in the address;
 *  - every address a name resolves to must be a public one — checked when the
 *    connection is made (the request's own DNS lookup), so a name that
 *    resolves to this computer, the home network or a cloud metadata address
 *    is never reached, not even after a redirect (at most MAX_REDIRECTS, each
 *    checked again);
 *  - the site's robots.txt is followed;
 *  - at most MAX_BYTES read, TIMEOUT_MS to answer, web pages only.
 * Nothing is sent but the GET itself (no cookies, no data of the household's).
 */

const USER_AGENT = 'BudgetCalendar/1.0 (self-hosted personal budgeting app)';
const ROBOTS_AGENT = 'budgetcalendar';
const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;
const ROBOTS_FRESH_MS = 86_400_000;

export type PageResult = { status: 'ok'; facts: PageFacts } | { status: 'blocked' | 'unreachable' | 'refused' | 'not-a-page' };

export interface PageReader {
  read(url: string): Promise<PageResult>;
}

/** One GET: the status, headers (lower-case) and body text — or an error. Injectable for tests. */
export type Getter = (url: URL) => Promise<{ status: number; headers: Record<string, string>; body: string }>;

// -- what may be reached -------------------------------------------------------

const v4 = (ip: string) => ip.split('.').map(Number) as [number, number, number, number];

/** An address on the public internet — not this computer, a private network, link-local, carrier NAT, multicast or reserved. */
export function isPublicAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = v4(ip);
    return !(
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0 && v4(ip)[2] === 0) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  if (isIP(ip) === 6) {
    const lower = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped) return isPublicAddress(mapped[1]!);
    return !(lower === '::' || lower === '::1' || /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower) || lower.startsWith('ff') || lower.startsWith('64:ff9b:') || lower.startsWith('2001:db8'));
  }
  return false;
}

/** An address that may be fetched at all (before any lookup). */
export function safeUrl(raw: string, base?: URL): URL | null {
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password) return null;
  if (url.port && url.port !== '80' && url.port !== '443') return null;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return isPublicAddress(host) ? url : null;
  if (host === 'localhost' || /\.(localhost|local|internal|lan|home|arpa)$/i.test(host) || !host.includes('.')) return null;
  return url;
}

type Resolve = (hostname: string, callback: (error: Error | null, addresses: LookupAddress[]) => void) => void;
const resolveAll: Resolve = (hostname, callback) => dnsLookup(hostname, { all: true }, callback);

/** The connection's own DNS lookup, refusing any name that resolves to a non-public address. */
export function guardedLookup(resolve: Resolve = resolveAll) {
  return (hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
    resolve(hostname, (error, addresses) => {
      if (error) return callback(error);
      if (addresses.length === 0 || addresses.some((address) => !isPublicAddress(address.address))) {
        return callback(Object.assign(new Error('Not a public address'), { code: 'ENOTPUBLIC' }));
      }
      if (options.all) return callback(null, addresses);
      return callback(null, addresses[0]!.address, addresses[0]!.family);
    });
  };
}

/** A real GET with the guarded lookup, size and time limits, and the usual compressions. */
const realGet: Getter = (url) =>
  new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      { method: 'GET', lookup: guardedLookup() as never, headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,text/plain;q=0.9', 'Accept-Encoding': 'gzip, deflate, br' }, timeout: TIMEOUT_MS },
      (response: IncomingMessage) => {
        const encoding = String(response.headers['content-encoding'] ?? '').toLowerCase();
        const stream = encoding === 'gzip' ? response.pipe(createGunzip()) : encoding === 'deflate' ? response.pipe(createInflate()) : encoding === 'br' ? response.pipe(createBrotliDecompress()) : response;
        const chunks: Buffer[] = [];
        let size = 0;
        stream.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) {
            request.destroy();
            stream.destroy();
            reject(new Error('too big'));
            return;
          }
          chunks.push(chunk);
        });
        stream.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: Object.fromEntries(Object.entries(response.headers).map(([key, value]) => [key.toLowerCase(), Array.isArray(value) ? value.join(', ') : String(value ?? '')])),
            body: new TextDecoder('utf-8').decode(Buffer.concat(chunks)),
          }),
        );
        stream.on('error', reject);
      },
    );
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', reject);
    request.end();
  });

// -- robots.txt ----------------------------------------------------------------

/** Whether robots.txt lets this app read `path`: its own group, else "*"; the longest matching rule wins; Allow wins a tie. */
export function robotsAllows(robots: string, path: string): boolean {
  const groups: { agents: string[]; rules: { allow: boolean; prefix: string }[] }[] = [];
  let current: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const match = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    const field = match[1]!.toLowerCase();
    const value = match[2]!.trim();
    if (field === 'user-agent') {
      if (!current || !lastWasAgent) groups.push((current = { agents: [], rules: [] }));
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((field === 'allow' || field === 'disallow') && current) {
      lastWasAgent = false;
      if (value) current.rules.push({ allow: field === 'allow', prefix: value.replace(/\*$/, '') });
    } else lastWasAgent = false;
  }
  const mine = groups.find((group) => group.agents.some((agent) => agent !== '*' && ROBOTS_AGENT.includes(agent)));
  const rules = (mine ?? groups.find((group) => group.agents.includes('*')))?.rules ?? [];
  const best = rules.filter((rule) => path.startsWith(rule.prefix)).sort((a, b) => b.prefix.length - a.prefix.length || Number(b.allow) - Number(a.allow))[0];
  return best ? best.allow : true;
}

// -- what a page says ------------------------------------------------------------

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
const decode = (text: string) =>
  text.replace(/&(#x?[0-9a-f]+|[a-z]+|#39);/gi, (whole, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower in ENTITIES) return ENTITIES[lower]!;
    if (lower.startsWith('#x')) return String.fromCodePoint(Number.parseInt(lower.slice(2), 16) || 32);
    if (lower.startsWith('#')) return String.fromCodePoint(Number(lower.slice(1)) || 32);
    return whole;
  });

type Json = Record<string, unknown>;
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]);

/** schema.org Product data in the page's JSON-LD (wherever it's nested). */
function jsonLdProducts(html: string): PageFacts['products'] {
  const found: PageFacts['products'] = [];
  const visit = (node: unknown, depth: number): void => {
    if (depth > 6 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach((item) => visit(item, depth + 1));
    const item = node as Json;
    const types = asArray(item['@type']).map(String);
    if (types.includes('Product')) {
      const brand = typeof item.brand === 'string' ? item.brand : typeof (item.brand as Json | undefined)?.name === 'string' ? ((item.brand as Json).name as string) : undefined;
      const gtins = ['gtin', 'gtin8', 'gtin12', 'gtin13', 'gtin14'].flatMap((key) => asArray(item[key]).map((value) => String(value).replace(/\D/g, ''))).filter((gtin) => gtin.length >= 8);
      const offers = asArray(item.offers).flatMap((offer) => [offer, ...asArray((offer as Json).offers)]) as Json[];
      const offer = offers.find((each) => each && (each.price !== undefined || each.lowPrice !== undefined) && (!each.priceCurrency || each.priceCurrency === 'USD'));
      const price = offer ? parseAmountToCents(String(offer.price ?? offer.lowPrice)) : null;
      const availability = String(offers.find((each) => each?.availability)?.availability ?? '');
      found.push({
        ...(typeof item.name === 'string' && { name: decode(item.name) }),
        ...(brand && { brand: decode(brand) }),
        gtins,
        ...(price !== null && price > 0 && { priceCents: price }),
        ...(availability && { availability: /InStock|InStoreOnly|LimitedAvailability|OnlineOnly/i.test(availability) ? ('in-stock' as const) : /OutOfStock|SoldOut|Discontinued/i.test(availability) ? ('out-of-stock' as const) : ('other' as const) }),
      });
    }
    for (const [key, value] of Object.entries(item)) if (key === '@graph' || (typeof value === 'object' && key !== 'offers')) visit(value, depth + 1);
  };
  for (const match of html.matchAll(/<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      visit(JSON.parse(match[1]!), 0);
    } catch {
      // A page's broken JSON-LD says nothing.
    }
  }
  return found;
}

/** A page's visible text (lower-case, spaces collapsed) and its product data. */
export function pageFacts(html: string): PageFacts {
  const text = decode(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  return { text, products: jsonLdProducts(html) };
}

export function createPageReader({ get = realGet, now = Date.now }: { get?: Getter; now?: () => number } = {}): PageReader {
  const robots = new Map<string, { at: number; text: string | null }>();

  async function follow(start: URL): Promise<{ status: number; headers: Record<string, string>; body: string } | null> {
    let url = start;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const response = await get(url);
      if (response.status < 300 || response.status >= 400) return response;
      const next = response.headers.location ? safeUrl(response.headers.location, url) : null;
      if (!next) return null;
      url = next;
    }
    return null;
  }

  async function allowed(url: URL): Promise<boolean> {
    const cached = robots.get(url.origin);
    let text = cached && now() - cached.at < ROBOTS_FRESH_MS ? cached.text : undefined;
    if (text === undefined) {
      const response = await follow(new URL('/robots.txt', url.origin)).catch(() => null);
      text = response && response.status === 200 ? response.body : null;
      robots.set(url.origin, { at: now(), text });
    }
    return text === null || robotsAllows(text, url.pathname + url.search);
  }

  return {
    async read(raw) {
      const url = safeUrl(raw);
      if (!url) return { status: 'refused' };
      try {
        if (!(await allowed(url))) return { status: 'blocked' };
        const response = await follow(url);
        if (!response || response.status !== 200) return { status: 'unreachable' };
        const type = response.headers['content-type'] ?? '';
        if (type && !/text\/html|application\/xhtml|text\/plain/i.test(type)) return { status: 'not-a-page' };
        return { status: 'ok', facts: pageFacts(response.body) };
      } catch (error) {
        return { status: (error as { code?: string }).code === 'ENOTPUBLIC' ? 'refused' : 'unreachable' };
      }
    },
  };
}
