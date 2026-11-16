import { writeFileSync } from 'node:fs';
import { beforeEach, describe, expect, test } from 'vitest';
import type { ProductSearch } from '../../server/shopLocal/webSearch';
import { addDaysISO, fromISODate, todayISO } from '../../src/services/dateUtils';
import { DEFAULT_SHOP_LOCAL } from '../../src/services/shopLocalSettings';
import type { AmazonShipment, LocalDeal, ShopLocalSettings } from '../../src/types';
import { alertClock, getTestBackend, googleUpstream, resetTestBackend, shopLocalUpstream, type TestBackend } from '../support/backend';

let backend: TestBackend;
const today = todayISO();
const STORE = 'https://fabrikamfeed.example';
const DOG_FOOD = `${STORE}/p/dog-food-30`;
const TOWELS = `${STORE}/p/paper-towels`;
/** 08:00 local, `days` from today: after the default send hour. */
const at8 = (days: number) => {
  const day = fromISODate(addDaysISO(today, days));
  day.setHours(8);
  return day.getTime();
};

let sent: string[];
const textOf = (raw: string) => Buffer.from(/text\/plain[^]*?\r\n\r\n([^]*?)\r\n--/.exec(raw)![1]!.replace(/\r\n/g, ''), 'base64').toString('utf8');
const call = async <T>(path: string, body?: unknown) => {
  const response = await backend.app.fetch(new Request(`http://localhost${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  return (await response.json()) as T;
};

/** Amazon orders of one product, `daysAgo` each. */
const bought = (name: string, asin: string, cents: number, daysAgo: number[]) =>
  call('/api/import/amazon/commit', {
    shipments: daysAgo.map((days, index): AmazonShipment => ({
      orderId: `111-${asin.slice(-4)}${index}00-0000000`,
      orderDate: addDaysISO(today, -days),
      shipDate: addDaysISO(today, -days),
      items: [{ name, asin, quantity: 1, unitPriceCents: cents, shippingCents: 0, discountCents: 0 }],
      totalCents: cents,
    })),
  });

const shopLocal = async (fields: Partial<ShopLocalSettings> = {}) =>
  backend.repos.saveSettings({
    ...(await backend.repos.getSettings()),
    shopLocal: { ...DEFAULT_SHOP_LOCAL, enabled: true, area: { query: 'Maple Groves, KS', label: 'Maple Groves, Kansas', lat: 38.5, lon: -97.25 }, ...fields },
  });
const run = () => call('/api/shop-local/run', {});
const pageReads = (url: string) => shopLocalUpstream.calls.pages.filter((each) => each === url).length;

beforeEach(async () => {
  await resetTestBackend();
  backend = await getTestBackend();
  sent = [];
  writeFileSync(backend.envPath, 'GOOGLE_CLIENT_ID=client\nGMAIL_REFRESH_TOKEN=rt-proactive\nGMAIL_ADDRESS=pat@example.com\n');
  googleUpstream.handler = async (url, init) => {
    if (url.includes('/token')) return Response.json({ access_token: 'at-proactive', expires_in: 3600 });
    sent.push(Buffer.from(JSON.parse(init!.body as string).raw, 'base64url').toString('utf8'));
    return Response.json({ id: 'm' });
  };
  alertClock.now = () => at8(0);
  // The daily email on, with only what needs attention (no Monday summary to muddle "nothing new").
  await backend.repos.saveSettings({ lowBalanceThresholdCents: 10_000, alerts: { enabled: true, lowBalance: true, billsDue: true, overdue: true, weekly: false, sendHour: 7 } });
  await shopLocal();
  shopLocalUpstream.stores = async () => [{ osmId: 'node/1', name: 'Fabrikam Feed & Pet', website: STORE, lat: 38.51, lon: -97.25 }];
  // Prices on the pages, and no word about stock.
  shopLocalUpstream.pages = { [DOG_FOOD]: '<h1>Dog Food 30 lb</h1><p>$64.99</p>', [TOWELS]: '<h1>Paper Towels 6 Count</h1><p>$11.99</p>' };
  shopLocalUpstream.search = {
    model: 'claude-sonnet-5-5',
    search: async (query) => {
      const url = query.product.name.startsWith('Dog') ? DOG_FOOD : TOWELS;
      // The price the search reports is the one on the page (a price counts only when the page shows it).
      const priceText = /\$\d+\.\d\d/.exec(shopLocalUpstream.pages[url]!)![0];
      return { listings: [{ storeName: 'Fabrikam Feed & Pet', storeWebsite: STORE, url, title: query.product.name, priceText }], usage: { model: 'claude-sonnet-5-5', searches: 1, fetches: 0, inputTokens: 1, outputTokens: 1 } };
    },
  } satisfies ProductSearch;
});

describe('Shop Local: something bought regularly that’s coming up', () => {
  test('bought every six weeks, last five weeks ago: one refresh of its page, one email line; the next day says nothing new; never called in stock', async () => {
    await bought('Dog Food 30 lb', 'B000TEST01', 6_999, [119, 77, 35]);
    await run();
    expect(shopLocalUpstream.calls.searches).toHaveLength(1);

    // Its price was last read ten days ago: due now, so it's read again — once.
    await backend.db.query(`UPDATE product_listings SET checked_at = now() - interval '10 days'`);
    shopLocalUpstream.calls.pages = [];
    await run();
    expect(pageReads(DOG_FOOD)).toBe(1);
    await run();
    expect(pageReads(DOG_FOOD)).toBe(1);
    // Fresh results aren't looked up again: the page read was free.
    expect(shopLocalUpstream.calls.searches).toHaveLength(1);

    const { deals } = await call<{ deals: LocalDeal[] }>('/api/shop-local/coming-up');
    expect(deals).toEqual([expect.objectContaining({ name: 'Dog Food 30 lb', storeName: 'Fabrikam Feed & Pet', priceCents: 6_499, lastPaidCents: 6_999, dueDate: addDaysISO(today, 7), inStock: false })]);

    expect(await backend.alerts.runIfDue()).toMatchObject({ ran: true, status: 'sent', alertCount: 1 });
    const text = textOf(sent[0]!);
    expect(text.split('Dog Food 30 lb: $64.99 at Fabrikam Feed & Pet, less than the $69.99 you paid last time')).toHaveLength(2);
    expect(text).not.toMatch(/in stock/i);

    alertClock.now = () => at8(1);
    expect(await backend.alerts.runIfDue()).toMatchObject({ ran: true, status: 'nothing' });
    expect(sent).toHaveLength(1);
  });

  test('in stock only when the store’s page says so; a recurring entry for it is named', async () => {
    shopLocalUpstream.pages[DOG_FOOD] = '<h1>Dog Food 30 lb</h1><p>$64.99</p><p>In stock</p>';
    const checking = await backend.repos.createAccount({ name: 'Checking', startingBalanceCents: 500_000, startingBalanceDate: addDaysISO(today, -200), createdAt: '' });
    await backend.repos.createRule({ accountId: checking, description: 'Dog food', amountCents: -6_999, frequency: { kind: 'monthlyDay', day: 15 }, startDate: addDaysISO(today, -200), createdAt: '' });
    await bought('Dog Food 30 lb', 'B000TEST01', 6_999, [119, 77, 35]);
    await run();
    const [deal] = (await call<{ deals: LocalDeal[] }>('/api/shop-local/coming-up')).deals;
    expect(deal).toMatchObject({ inStock: true, recurringName: 'Dog food' });
    const alert = (await backend.alerts.preview()).alerts.find((each) => each.kind === 'local-deal')!;
    expect(alert.detail).toContain('The store’s page says it’s in stock.');
    expect(alert.detail).toContain('It’s your recurring “Dog food” entry.');
  });

  test('not dearer, and not something that isn’t due: neither is a deal', async () => {
    shopLocalUpstream.pages[DOG_FOOD] = '<h1>Dog Food 30 lb</h1><p>$69.99</p>';
    await bought('Dog Food 30 lb', 'B000TEST01', 6_999, [119, 77, 35]);
    // Last bought a week ago: not due for five weeks.
    await bought('Paper Towels 6 Count', 'B000TEST02', 1_299, [91, 49, 7]);
    await run();
    expect((await call<{ deals: LocalDeal[] }>('/api/shop-local/coming-up')).deals).toEqual([]);
  });

  test('switched off for the email: still on the page, not in the email', async () => {
    await shopLocal({ emailDeals: false });
    await bought('Dog Food 30 lb', 'B000TEST01', 6_999, [119, 77, 35]);
    await run();
    expect((await call<{ deals: LocalDeal[] }>('/api/shop-local/coming-up')).deals).toHaveLength(1);
    expect(await backend.alerts.runIfDue()).toMatchObject({ ran: true, status: 'nothing' });
  });

  test('what’s coming due is looked up before what’s spent on most (within the month’s cap)', async () => {
    await shopLocal({ monthlyLookups: 1 });
    // Paper towels: more spent on, but bought a week ago.
    await bought('Paper Towels 6 Count', 'B000TEST02', 9_999, [91, 49, 7]);
    await bought('Dog Food 30 lb', 'B000TEST01', 6_999, [119, 77, 35]);
    await run();
    expect(shopLocalUpstream.calls.searches.map((query) => query.product.name)).toEqual(['Dog Food 30 lb']);
    const { rows } = await backend.db.query<{ requested_by: string }>(`SELECT requested_by FROM shop_research r JOIN products p ON p.id = r.product_id WHERE p.name = 'Dog Food 30 lb'`);
    expect(rows).toEqual([{ requested_by: 'due' }]);
  });

  test('REGRESSION: a store page that fails on the re-check keeps what it showed before — the match and the price stay', async () => {
    await bought('Dog Food 30 lb', 'B000TEST01', 6_999, [119, 77, 35]);
    await run();
    await backend.db.query(`UPDATE product_listings SET checked_at = now() - interval '10 days'`);
    // The store's site is down when it comes due.
    delete shopLocalUpstream.pages[DOG_FOOD];
    await run();
    // Still down the next time it's tried: still kept.
    await run();
    const { rows } = await backend.db.query<{ match_tier: string; price_cents: string | null }>('SELECT match_tier, price_cents::text FROM product_listings');
    expect(rows).toEqual([{ match_tier: 'strong', price_cents: '6499' }]);
  });

  test('REGRESSION: a product marked “Not interested” is not offered on the page or in the email, nor looked up again in the background', async () => {
    await bought('Dog Food 30 lb', 'B000TEST01', 6_999, [119, 77, 35]);
    await run();
    expect((await call<{ deals: LocalDeal[] }>('/api/shop-local/coming-up')).deals).toHaveLength(1);

    const { rows } = await backend.db.query<{ id: number }>('SELECT id FROM products');
    await call(`/api/shop-local/products/${rows[0]!.id}/feedback`, { dismissed: true });
    expect((await call<{ deals: LocalDeal[] }>('/api/shop-local/coming-up')).deals).toEqual([]);
    expect(await backend.alerts.runIfDue()).toMatchObject({ ran: true, status: 'nothing' });

    // Its lookup has gone stale: it's not queued again, as due or for its spending.
    await backend.db.query(`UPDATE shop_research SET status = 'done', expires_at = now() - interval '1 day'`);
    shopLocalUpstream.calls.searches = [];
    await run();
    expect(shopLocalUpstream.calls.searches).toEqual([]);
    const queued = await backend.db.query<{ n: string }>(`SELECT count(*) AS n FROM shop_research WHERE status = 'queued'`);
    expect(Number(queued.rows[0]!.n)).toBe(0);
  });
});
