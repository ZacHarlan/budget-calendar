import { describe, expect, test } from 'vitest';
import { createPageReader, type Getter, guardedLookup, isPublicAddress, pageFacts, robotsAllows, safeUrl } from '../../server/shopLocal/pageCheck';

describe('reading a store’s page — addresses from a search are untrusted', () => {
  test('only public addresses: never this computer, the home network, link-local or cloud metadata', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.16.0.9', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:192.168.1.1', '224.0.0.1']) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
    for (const ip of ['93.184.216.34', '8.8.8.8', '2606:4700:4700::1111']) expect(isPublicAddress(ip), ip).toBe(true);
  });

  test('only http(s) on the usual ports, no credentials, no local names', () => {
    expect(safeUrl('https://fabrikamfeed.example/p/1')?.href).toBe('https://fabrikamfeed.example/p/1');
    for (const bad of ['file:///etc/passwd', 'ftp://store.example/', 'https://user:pass@store.example/', 'https://store.example:8080/', 'http://localhost/', 'http://router.local/', 'http://intranet/', 'http://192.168.1.1/', 'http://[::1]/']) {
      expect(safeUrl(bad), bad).toBeNull();
    }
  });

  test('a name that resolves to a private address is refused when connecting (also after the first check)', async () => {
    const lookup = guardedLookup((_host, callback) => callback(null, [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }]));
    const error = await new Promise((resolve) => lookup('sneaky.example', {}, resolve));
    expect(error).toMatchObject({ code: 'ENOTPUBLIC' });
    const fine = guardedLookup((_host, callback) => callback(null, [{ address: '93.184.216.34', family: 4 }]));
    expect(await new Promise((resolve) => fine('store.example', { all: true }, (_error: unknown, addresses: unknown) => resolve(addresses)))).toEqual([{ address: '93.184.216.34', family: 4 }]);
  });

  test('robots.txt: its own group, else everyone’s; the longest rule wins', () => {
    const robots = 'User-agent: *\nDisallow: /cart\nDisallow: /shop/\nAllow: /shop/dog-food\n\nUser-agent: SomeBot\nDisallow: /';
    expect(robotsAllows(robots, '/shop/dog-food/pro-plan')).toBe(true);
    expect(robotsAllows(robots, '/shop/cat-food')).toBe(false);
    expect(robotsAllows(robots, '/about')).toBe(true);
    expect(robotsAllows('User-agent: BudgetCalendar\nDisallow: /\n\nUser-agent: *\nAllow: /', '/anything')).toBe(false);
  });

  test('a page’s text and its schema.org product data', () => {
    const html = `<html><head><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Product","name":"Pro Plan Adult Chicken &amp; Rice 30 lb","brand":{"@type":"Brand","name":"Purina"},"gtin12":"036000291452","offers":{"@type":"Offer","price":"67.99","priceCurrency":"USD","availability":"https://schema.org/InStock"}}]}</script><style>.x{}</style></head>
      <body><h1>Pro Plan Adult Chicken &amp; Rice</h1><p>Only&nbsp;$67.99</p><script>track()</script></body></html>`;
    expect(pageFacts(html)).toEqual({
      text: 'pro plan adult chicken & rice only $67.99',
      products: [{ name: 'Pro Plan Adult Chicken & Rice 30 lb', brand: 'Purina', gtins: ['036000291452'], priceCents: 6_799, availability: 'in-stock' }],
    });
  });

  test('a redirect is checked again; robots are followed; only web pages are read', async () => {
    const pages: Record<string, { status: number; headers?: Record<string, string>; body?: string }> = {
      'https://store.example/robots.txt': { status: 200, body: 'User-agent: *\nDisallow: /private' },
      'https://store.example/p/1': { status: 301, headers: { location: '/p/one' } },
      'https://store.example/p/one': { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: '<h1>Dog Food</h1>' },
      'https://store.example/p/2': { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } },
      'https://store.example/p/pdf': { status: 200, headers: { 'content-type': 'application/pdf' }, body: '%PDF' },
    };
    const seen: string[] = [];
    const get: Getter = async (url) => {
      seen.push(url.href);
      const page = pages[url.href];
      if (!page) throw new Error('unreachable');
      return { status: page.status, headers: page.headers ?? {}, body: page.body ?? '' };
    };
    const reader = createPageReader({ get });
    expect(await reader.read('https://store.example/p/1')).toEqual({ status: 'ok', facts: { text: 'dog food', products: [] } });
    expect(await reader.read('https://store.example/p/2')).toEqual({ status: 'unreachable' });
    expect(await reader.read('https://store.example/private/thing')).toEqual({ status: 'blocked' });
    expect(await reader.read('https://store.example/p/pdf')).toEqual({ status: 'not-a-page' });
    expect(await reader.read('http://10.0.0.1/admin')).toEqual({ status: 'refused' });
    // The metadata address was never asked for; robots.txt once for the site.
    expect(seen).not.toContain('http://169.254.169.254/latest/meta-data');
    expect(seen.filter((url) => url.endsWith('/robots.txt'))).toHaveLength(1);
  });
});
