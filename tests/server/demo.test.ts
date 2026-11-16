import { describe, expect, test, vi } from 'vitest';
import { buildDemoData } from '../../server/demo/demoData';
import { createDatasetRouter } from '../../server/demo/datasetRouter';
import type { DemoBackend } from '../../server/demo/demoBackend';
import { CATEGORIES } from '../../src/services/categories';
import { addDaysISO, todayISO } from '../../src/services/dateUtils';
import { findSubscriptions } from '../../src/services/subscriptions';
import type { Account, EnrichedTransaction, Receipt, RecurringRule, ShopLocalStatus, ShopLocalSummary } from '../../src/types';
import { getDemoBackend, getTestBackend } from '../support/backend';

const INTERNAL = new Set(['Transfers', 'Credit Card Payments']);
// A spread of days to build from: month ends, a leap day, mid-month, both sides of New Year.
const DAYS = ['2026-10-16', '2026-12-31', '2027-01-01', '2027-03-01', '2027-06-30', '2027-08-15', '2028-02-29', '2028-11-07'];

describe('the demo household', () => {
  test.each(DAYS)('built on %s: $75,000 a year in, about $65,000 out on bills and spending', (today) => {
    const data = buildDemoData(today);
    // Exactly 52 weeks back, so exactly 26 paydays.
    const year = data.transactions.filter((tx) => tx.date > addDaysISO(today, -364));
    const income = year.filter((tx) => tx.category === 'Income').reduce((sum, tx) => sum + tx.amountCents, 0);
    const spending = year.filter((tx) => tx.amountCents < 0 && !INTERNAL.has(tx.category)).reduce((sum, tx) => sum - tx.amountCents, 0);
    const loanPayments = year.filter((tx) => tx.account === 'checking' && /LOAN PMT/.test(tx.description)).reduce((sum, tx) => sum - tx.amountCents, 0);
    expect(income).toBe(26 * 288_462);
    expect(spending + loanPayments).toBeGreaterThan(6_000_000);
    expect(spending + loanPayments).toBeLessThan(6_800_000);
    expect(data.transactions.every((tx) => tx.date <= today && tx.date >= addDaysISO(today, -800))).toBe(true);
  });

  test.each(DAYS)('built on %s: three cards, a car loan and a student loan owing; checking never runs dry', (today) => {
    const data = buildDemoData(today);
    const debts = data.accounts.filter((account) => account.kind === 'debt');
    expect(debts.map((account) => account.key).sort()).toEqual(['auto', 'mastercard', 'store', 'student', 'visa']);
    for (const debt of debts.filter((account) => account.key !== 'store')) expect(debt.balanceCents, debt.key).toBeLessThan(-100_000);
    expect(debts.every((debt) => debt.aprBps! > 0 && debt.minimumPaymentCents! > 0)).toBe(true);
    // Day by day, checking stays above zero.
    const opening = data.accounts.find((account) => account.key === 'checking')!.balanceCents - data.transactions.filter((tx) => tx.account === 'checking').reduce((sum, tx) => sum + tx.amountCents, 0);
    let balance = opening;
    const byDay = new Map<string, number>();
    for (const tx of data.transactions.filter((t) => t.account === 'checking')) byDay.set(tx.date, (byDay.get(tx.date) ?? 0) + tx.amountCents);
    for (const [, cents] of [...byDay].sort()) {
      balance += cents;
      expect(balance).toBeGreaterThan(0);
    }
  });

  test('categorized from the app’s own list; stores invented except the brands everyone knows; the same day gives the same data', () => {
    const data = buildDemoData('2026-10-16');
    expect(data.transactions.every((tx) => (CATEGORIES as readonly string[]).includes(tx.category))).toBe(true);
    const text = data.transactions.map((tx) => tx.description).join('\n');
    for (const brand of ['NETFLIX', 'AMAZON', 'SPOTIFY', 'GOOGLE', 'COSTCO', 'WALMART', 'STARBUCKS', 'TARGET']) expect(text).toContain(brand);
    for (const invented of ['FRESH FIELDS MARKET', 'ROSIE\'S DINER', 'OAKMONT PROPERTY', 'NORTHWIND LOGISTI']) expect(text).toContain(invented);
    expect(buildDemoData('2026-10-16')).toEqual(data);
  });

  test('every receipt adds up: its lines to the subtotal, subtotal and tax to the total, the total to its purchase', () => {
    const data = buildDemoData('2026-10-16');
    expect(data.receipts.length).toBeGreaterThanOrEqual(6);
    for (const receipt of data.receipts) {
      expect(receipt.items.reduce((sum, item) => sum + item.amountCents, 0)).toBe(receipt.subtotalCents);
      expect(receipt.subtotalCents + receipt.taxCents).toBe(receipt.totalCents);
      const purchase = data.transactions[receipt.transaction]!;
      expect(-purchase.amountCents).toBe(receipt.totalCents);
      expect(purchase.date).toBe(receipt.date);
      expect(receipt.items.every((item) => item.amountCents > 0)).toBe(true);
    }
  });
});

describe('the demo backend', () => {
  const call = async <T>(path: string, init?: RequestInit) => {
    const response = await (await getDemoBackend()).app.fetch(new Request(`http://localhost/api/${path}`, init));
    return { status: response.status, headers: response.headers, body: response.headers.get('content-type')?.includes('json') ? ((await response.json()) as T) : await response.text() };
  };
  const rpc = <T>(method: string, ...args: unknown[]) =>
    call<{ result: T }>(`rpc/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ args }) }).then((r) => (r.body as { result: T }).result);

  test('the whole app over the household: accounts, history, a subscription that just went up, streaming services that overlap', async () => {
    const accounts = await rpc<Account[]>('listAccounts');
    expect(accounts.map((account) => account.name)).toContain('Harbor Credit Union – Everyday Checking (4821)');
    const transactions = await rpc<EnrichedTransaction[]>('listTransactionsThrough', todayISO());
    expect(transactions.length).toBeGreaterThan(1_500);
    const found = findSubscriptions(transactions, todayISO());
    expect(found.increases.map(({ subscription }) => subscription.service?.name)).toContain('Spotify');
    expect(found.overlaps.map((overlap) => overlap.label)).toContain('video streaming services');
    // The real database is untouched.
    const live = await getTestBackend();
    expect((await live.repos.listAccounts()).some((account) => account.name.startsWith('Harbor Credit Union'))).toBe(false);
  });

  test('opens on checking, with the regular money in and out saved as recurring — so the month ahead is projected', async () => {
    const accounts = await rpc<Account[]>('listAccounts');
    const settings = await rpc<{ defaultAccountFilter?: number[] }>('getSettings');
    expect(settings.defaultAccountFilter).toHaveLength(1);
    expect(accounts.find((account) => account.id === settings.defaultAccountFilter?.[0])?.name).toBe('Harbor Credit Union – Everyday Checking (4821)');
    const rules = await rpc<RecurringRule[]>('listRules');
    expect(rules.length).toBeGreaterThanOrEqual(8);
    expect(rules.find((rule) => rule.description.startsWith('Paycheck'))).toMatchObject({ amountCents: 288_462, frequency: { kind: 'weekly', intervalWeeks: 2 } });
  });

  test('Shop Local, made up end to end: matched products at invented stores, figures that add up, nothing ever looked up', async () => {
    const summary = (await call<ShopLocalSummary>('shop-local/summary?from=2000-01-01&to=2100-12-31')).body as ShopLocalSummary;
    expect(summary.productsMatched).toBeGreaterThanOrEqual(3);
    expect(summary.potentialLocalCents).toBeGreaterThan(0);
    expect(summary.potentialLocalCents).toBeLessThanOrEqual(summary.analyzedCents);
    expect(summary.split.actualLocalCents + summary.split.withAlternativeCents + summary.split.withoutAlternativeCents).toBe(summary.analyzedCents);
    const businesses = ((await call<{ businesses: { name: string; website?: string }[] }>('shop-local/businesses')).body as { businesses: { name: string; website?: string }[] }).businesses;
    expect(businesses.length).toBeGreaterThanOrEqual(3);
    // Made-up stores at addresses that can't exist.
    expect(businesses.every((business) => business.website?.endsWith('.example'))).toBe(true);
    const status = (await call<ShopLocalStatus>('shop-local')).body as ShopLocalStatus;
    expect(status).toMatchObject({ settings: { enabled: true }, searchReady: false });
  });

  test('receipts, read and matched, with pictures that run nothing', async () => {
    const { body } = await call<{ receipts: Receipt[] }>('receipts');
    const receipts = (body as { receipts: Receipt[] }).receipts;
    expect(receipts.length).toBeGreaterThanOrEqual(6);
    expect(receipts.every((receipt) => receipt.status === 'read' && receipt.transaction && receipt.items.length > 0)).toBe(true);
    const picture = await call(`receipts/${receipts[0]!.id}/image`);
    expect(picture.headers.get('content-type')).toBe('image/svg+xml');
    expect(picture.headers.get('content-security-policy')).toMatch(/default-src 'none'.*sandbox/);
    expect(picture.body).toContain('DEMO DATA - NOT A REAL RECEIPT');
    // Its "folder" is not a path on this computer.
    expect(((await call<{ status: { folder: string } }>('receipts')).body as { status: { folder: string } }).status.folder).toMatch(/demo/);
  });

  test('no bank and no email: the made-up household reaches nobody', async () => {
    expect((await call<{ configured: boolean }>('simplefin/status')).body).toMatchObject({ configured: false });
    expect((await call<{ gmail: { connected: boolean } }>('alerts/status')).body).toMatchObject({ gmail: { connected: false } });
    expect((await call('alerts/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBeGreaterThanOrEqual(400);
  });
});

describe('createDatasetRouter', () => {
  const backend = (label: string, close = vi.fn(async () => undefined)) =>
    ({ app: { fetch: async () => new Response(label) }, close }) as unknown as DemoBackend & { close: typeof close };

  test('only a request that says "demo" — by header or in the address — goes to the demo', async () => {
    const router = createDatasetRouter({ live: async () => new Response('live'), demo: async () => backend('demo'), today: () => '2026-10-16' });
    const text = async (request: Request) => (await router.fetch(request)).text();
    expect(await text(new Request('http://localhost/api/health'))).toBe('live');
    expect(await text(new Request('http://localhost/api/health', { headers: { 'X-Budget-Dataset': 'demo' } }))).toBe('demo');
    expect(await text(new Request('http://localhost/api/receipts/1/image?dataset=demo'))).toBe('demo');
    expect(await text(new Request('http://localhost/api/health', { headers: { 'X-Budget-Dataset': 'live' } }))).toBe('live');
  });

  test('built once a day: a new day builds afresh and closes the old one; a failed build is tried again', async () => {
    let day = '2026-10-16';
    const first = backend('first');
    const built: string[] = [];
    let fail = false;
    const router = createDatasetRouter({
      live: async () => new Response('live'),
      today: () => day,
      demo: async (today) => {
        built.push(today);
        if (fail) throw new Error('boom');
        return built.length === 1 ? first : backend('second');
      },
    });
    const demoRequest = () => new Request('http://localhost/api/health', { headers: { 'X-Budget-Dataset': 'demo' } });
    await router.fetch(demoRequest());
    await router.fetch(demoRequest());
    expect(built).toEqual(['2026-10-16']);
    day = '2026-10-17';
    fail = true;
    await expect(router.fetch(demoRequest())).rejects.toThrow('boom');
    fail = false;
    expect(await (await router.fetch(demoRequest())).text()).toBe('second');
    expect(built).toEqual(['2026-10-16', '2026-10-17', '2026-10-17']);
    expect(first.close).toHaveBeenCalled();
  });
});
