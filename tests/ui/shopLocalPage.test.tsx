import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { App } from '../../src/App';
import { ShopLocalPage } from '../../src/components/shopLocal/ShopLocalPage';
import { saveSettings } from '../../src/db/settingsRepo';
import { addDaysISO, todayISO } from '../../src/services/dateUtils';
import { DEFAULT_SHOP_LOCAL } from '../../src/services/shopLocalSettings';
import type { AmazonShipment } from '../../src/types';
import { getTestBackend, shopLocalUpstream } from '../support/backend';
import { goTo } from '../support/navigate';
import { db } from '../support/testDb';

const today = todayISO();
const TITLE = 'Purina Pro Plan Adult Chicken & Rice Dog Food, 30 lb';
const AREA = { query: 'Maple Groves, KS', label: 'Maple Groves, Kansas', city: 'Maple Groves', state: 'Kansas', lat: 38.5, lon: -97.25 };

const api = async (path: string, body?: unknown) =>
  (await getTestBackend()).app.fetch(new Request(`http://localhost/api/${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));

/** The dog food bought three times over 90 days, paper towels once; the dog food found at a local store whose page shows it. */
async function household() {
  const shipments: AmazonShipment[] = [30, 75, 120].map((back, index) => ({
    orderId: `111-000000${index}-0000000`,
    orderDate: addDaysISO(today, -back),
    shipDate: addDaysISO(today, -back),
    items: [{ name: 'Purina Pro Plan Adult Chicken & Rice Dog Food, 30 lb. Bag', asin: 'B000TEST01', quantity: 1, unitPriceCents: 6_999, shippingCents: 0, discountCents: 0 }],
    totalCents: 6_999,
  }));
  shipments.push({ orderId: '111-0000009-0000000', orderDate: addDaysISO(today, -40), shipDate: addDaysISO(today, -40), items: [{ name: 'Paper Towels, 6 Count', asin: 'B000TEST02', quantity: 1, unitPriceCents: 1_299, shippingCents: 0, discountCents: 0 }], totalCents: 1_299 });
  await api('import/amazon/commit', { shipments });
  await (await getTestBackend()).db.query(`UPDATE products SET brand = 'Purina', gtin = '00036000291452' WHERE name LIKE 'Purina%'`);
  await api('shop-local/run', {});
}

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await saveSettings({ lowBalanceThresholdCents: 10_000, setupDone: true, shopLocal: { ...DEFAULT_SHOP_LOCAL, enabled: true, area: AREA } });
  shopLocalUpstream.stores = async () => [{ osmId: 'node/1', name: 'Fabrikam Feed & Pet', website: 'https://fabrikamfeed.example', lat: 38.51, lon: -97.25 }];
  shopLocalUpstream.pages = {
    'https://fabrikamfeed.example/p/pro-plan-30': `<h1>${TITLE}</h1><p>UPC 036000291452</p><p>$67.99</p><p>In stock</p>`,
    'https://fabrikamfeed.example/about': '<p>Family owned since 1962.</p>',
  };
  shopLocalUpstream.search = {
    model: 'claude-sonnet-5-5',
    search: async (query) => ({
      listings: query.product.name.startsWith('Purina')
        ? [{ storeName: 'Fabrikam Feed & Pet', storeWebsite: 'https://fabrikamfeed.example', url: 'https://fabrikamfeed.example/p/pro-plan-30', title: TITLE, priceText: '$67.99', ownershipQuote: 'Family owned since 1962.', ownershipUrl: 'https://fabrikamfeed.example/about' }]
        : [],
      usage: { model: 'claude-sonnet-5-5', searches: 1, fetches: 0, inputTokens: 10, outputTokens: 1 },
    }),
  };
});

const tile = (label: string) => screen.getByText(label, { selector: 'p' }).parentElement!;

describe('Plan › Local shopping', () => {
  test('the overview, the split, the opportunities and the businesses agree; each listing as its page showed it; the score explains itself', async () => {
    await household();
    const user = userEvent.setup();
    render(<ShopLocalPage onOpenSettings={vi.fn()} />);
    expect(await screen.findByRole('heading', { name: 'Local Shopping Opportunities' })).toBeInTheDocument();
    await waitFor(() => expect(tile('Potential local spending')).toHaveTextContent('$209.97'));
    expect(tile('Spending analyzed')).toHaveTextContent('$222.96');
    expect(tile('Products available locally')).toHaveTextContent('1');
    expect(tile('Local businesses')).toHaveTextContent('1');
    // $67.99 instead of $69.99, three times.
    expect(tile('If bought locally')).toHaveTextContent('Save $6.00');
    expect(screen.getByRole('heading', { name: '94% of your analyzed spending has local alternatives' })).toBeInTheDocument();

    const products = screen.getByRole('list', { name: 'Products' });
    const card = within(products).getAllByRole('listitem')[0]!;
    expect(card).toHaveTextContent('Fabrikam Feed & Pet');
    expect(card).toHaveTextContent('Locally owned');
    expect(card).toHaveTextContent('Exact match');
    expect(card).toHaveTextContent('Save $6.00');
    await user.click(within(card).getByRole('button', { name: /^Stores: where Purina/ }));
    const stores = await within(card).findByRole('list', { name: /Where Purina/ });
    expect(stores).toHaveTextContent('In stock (the store’s page says so)');
    expect(within(stores).getByRole('link', { name: 'Store’s page' })).toHaveAttribute('href', 'https://fabrikamfeed.example/p/pro-plan-30');

    // Paper towels have no local match: only shown when asked.
    expect(products).not.toHaveTextContent('Paper Towels');
    await user.click(screen.getByRole('checkbox', { name: 'Show products without a local match' }));
    expect(screen.getByRole('list', { name: 'Products' })).toHaveTextContent('No local store found for it yet.');

    await user.click(screen.getByRole('button', { name: 'How it’s worked out' }));
    expect(within(screen.getByLabelText('Opportunity score parts')).getAllByRole('term')).toHaveLength(6);

    // Repeat purchases: three over 90 days is enough for a year.
    expect(screen.getByRole('region', { name: 'Your repeat purchases with local options' })).toHaveTextContent('Fabrikam Feed & Pet');

    // The user's say-so about a store.
    await user.selectOptions(screen.getByRole('combobox', { name: 'Who owns Fabrikam Feed & Pet?' }), 'Local multi-store business');
    await waitFor(async () => {
      const { rows } = await (await getTestBackend()).db.query<{ ownership: string }>('SELECT ownership FROM local_stores');
      expect(rows[0]!.ownership).toBe('local-chain');
    });
  }, 30_000);

  test('a price checked more than two weeks ago is labelled', async () => {
    await household();
    await (await getTestBackend()).db.query(`UPDATE product_listings SET checked_at = now() - interval '20 days'`);
    render(<ShopLocalPage onOpenSettings={vi.fn()} />);
    expect(await screen.findByText(/price checked over two weeks ago/)).toBeInTheDocument();
  });

  test('off: it says so, invents nothing, and opens Settings', async () => {
    await saveSettings({ lowBalanceThresholdCents: 10_000, setupDone: true });
    const onOpenSettings = vi.fn();
    const user = userEvent.setup();
    render(<ShopLocalPage onOpenSettings={onOpenSettings} />);
    expect(await screen.findByRole('note')).toHaveTextContent('Shop Local is off.');
    expect(tile('Potential local spending')).toHaveTextContent('$0.00');
    await user.click(screen.getByRole('button', { name: 'Open Settings' }));
    expect(onOpenSettings).toHaveBeenCalled();
  });

  test('in the demo it says its stores are made up and nothing is looked up — no Settings to open', async () => {
    render(<ShopLocalPage demo onOpenSettings={vi.fn()} />);
    expect(await screen.findByRole('note')).toHaveTextContent('the demo looks nothing up');
    expect(screen.queryByRole('button', { name: 'Open Settings' })).not.toBeInTheDocument();
  });

  test('it’s in the header, under Plan', async () => {
    const user = userEvent.setup();
    render(<App />);
    await goTo(user, 'Plan', 'Local shopping');
    expect(await screen.findByRole('heading', { name: 'Local Shopping Opportunities' })).toBeInTheDocument();
  });
});
