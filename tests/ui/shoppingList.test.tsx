import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ShopLocalPage } from '../../src/components/shopLocal/ShopLocalPage';
import { saveSettings } from '../../src/db/settingsRepo';
import { addDaysISO, todayISO } from '../../src/services/dateUtils';
import { DEFAULT_SHOP_LOCAL } from '../../src/services/shopLocalSettings';
import type { AmazonShipment } from '../../src/types';
import { getTestBackend, shopLocalUpstream } from '../support/backend';
import { db } from '../support/testDb';

const today = todayISO();
const TITLE = 'Purina Pro Plan Adult Chicken & Rice Dog Food, 30 lb';
const NAME = 'Purina Pro Plan Adult Chicken & Rice Dog Food, 30 lb. Bag';

const api = async (path: string, body?: unknown) =>
  (await getTestBackend()).app.fetch(new Request(`http://localhost/api/${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await saveSettings({ lowBalanceThresholdCents: 10_000, setupDone: true, shopLocal: { ...DEFAULT_SHOP_LOCAL, enabled: true, area: { query: 'Maple Groves, KS', label: 'Maple Groves, Kansas', lat: 38.5, lon: -97.25 } } });
  shopLocalUpstream.stores = async () => [{ osmId: 'node/1', name: 'Fabrikam Feed & Pet', website: 'https://fabrikamfeed.example', lat: 38.51, lon: -97.25 }];
  shopLocalUpstream.pages = { 'https://fabrikamfeed.example/p/pro-plan-30': `<h1>${TITLE}</h1><p>UPC 036000291452</p><p>$67.99</p>` };
  shopLocalUpstream.search = {
    model: 'claude-sonnet-5-5',
    search: async () => ({
      listings: [{ storeName: 'Fabrikam Feed & Pet', storeWebsite: 'https://fabrikamfeed.example', url: 'https://fabrikamfeed.example/p/pro-plan-30', title: TITLE, priceText: '$67.99' }],
      usage: { model: 'claude-sonnet-5-5', searches: 1, fetches: 0, inputTokens: 1, outputTokens: 1 },
    }),
  };
  const shipments: AmazonShipment[] = [{ orderId: '111-0000001-0000000', orderDate: addDaysISO(today, -20), shipDate: addDaysISO(today, -20), items: [{ name: NAME, asin: 'B000TEST01', quantity: 1, unitPriceCents: 6_999, shippingCents: 0, discountCents: 0 }], totalCents: 6_999 }];
  await api('import/amazon/commit', { shipments });
  await (await getTestBackend()).db.query(`UPDATE products SET brand = 'Purina', gtin = '00036000291452'`);
  await api('shop-local/run', {});
});

describe('Plan › Local shopping › the shopping list', () => {
  test('add it, see the stop beside what it cost before; a later charge there is asked about — Yes, and it counts as acted on', async () => {
    const user = userEvent.setup();
    const first = render(<ShopLocalPage onOpenSettings={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: `Add to list: ${NAME}` }));
    const stops = await screen.findByRole('list', { name: 'Stops' });
    expect(stops).toHaveTextContent('Fabrikam Feed & Pet');
    expect(stops).toHaveTextContent('Here: $67.99 for what was $69.99 last time');
    expect(await screen.findByRole('button', { name: `On your list: ${NAME}` })).toBeDisabled();

    // A charge at the store, after it went on the list.
    const backend = await getTestBackend();
    const card = await backend.repos.createAccount({ name: 'Northwind Card', kind: 'debt', startingBalanceCents: 0, startingBalanceDate: addDaysISO(today, -60), createdAt: '' });
    await backend.repos.createTransaction({ accountId: card, date: today, description: 'DEBIT CARD FABRIKAM FEED AND PET MAPLE GROVES KS', amountCents: -6_799, source: 'simplefin', createdAt: '' });
    first.unmount();
    render(<ShopLocalPage onOpenSettings={vi.fn()} />);
    const asked = await screen.findByRole('list', { name: 'Did you buy it there?' });
    expect(asked).toHaveTextContent(`Did you buy ${NAME} at Fabrikam Feed & Pet? There’s a $67.99 charge there`);
    await user.click(within(asked).getByRole('button', { name: 'Yes' }));
    expect(await screen.findByRole('list', { name: 'Bought locally' })).toHaveTextContent('(a charge you confirmed)');
    expect(screen.getByText(/Acted on this past year: 1 item from your list bought locally \(\$67\.99 in charges you confirmed\)/)).toBeInTheDocument();
  }, 30_000);

  test('save stars it; not interested hides it (and it can be shown again); “not the same product” stops a listing counting', async () => {
    const user = userEvent.setup();
    render(<ShopLocalPage onOpenSettings={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: `Save: ${NAME}` }));
    expect(await screen.findByLabelText('Saved')).toBeInTheDocument();

    // Its only listing flagged: no local match any more — the product leaves the matched list, and the figures drop.
    await user.click(screen.getByRole('button', { name: `Stores: where ${NAME} is sold` }));
    await user.click(await screen.findByRole('button', { name: 'Not the same product' }));
    await waitFor(() => expect(screen.getByText('Potential local spending', { selector: 'p' }).parentElement).toHaveTextContent('$0.00'));
    await user.click(screen.getByRole('checkbox', { name: 'Show products without a local match' }));
    await user.click(await screen.findByRole('button', { name: `Stores: where ${NAME} is sold` }));
    expect(await screen.findByText(/You said this isn’t the same product/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Count it again' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: `Not interested: ${NAME}` }));
    await waitFor(() => expect(screen.queryByRole('button', { name: `Save: ${NAME}` }) ?? screen.queryByRole('button', { name: `Saved: ${NAME}` })).toBeNull());
    await user.click(screen.getByRole('checkbox', { name: 'Show ones you’re not interested in' }));
    expect(await screen.findByRole('button', { name: `Show again: ${NAME}` })).toBeInTheDocument();
  }, 30_000);
});
