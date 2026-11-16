import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ShopLocalPage } from '../../src/components/shopLocal/ShopLocalPage';
import { saveSettings } from '../../src/db/settingsRepo';
import { addDaysISO, formatShortDate, todayISO } from '../../src/services/dateUtils';
import { DEFAULT_SHOP_LOCAL } from '../../src/services/shopLocalSettings';
import type { AmazonShipment } from '../../src/types';
import { getTestBackend, shopLocalUpstream } from '../support/backend';
import { db } from '../support/testDb';

const today = todayISO();
const NAME = 'Dog Food Adult Chicken 30 lb';
const PAGE = 'https://fabrikamfeed.example/p/dog-food-30';

const api = async (path: string, body?: unknown) =>
  (await getTestBackend()).app.fetch(new Request(`http://localhost/api/${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await saveSettings({ lowBalanceThresholdCents: 10_000, setupDone: true, shopLocal: { ...DEFAULT_SHOP_LOCAL, enabled: true, area: { query: 'Maple Groves, KS', label: 'Maple Groves, Kansas', lat: 38.5, lon: -97.25 } } });
  shopLocalUpstream.stores = async () => [{ osmId: 'node/1', name: 'Fabrikam Feed & Pet', website: 'https://fabrikamfeed.example', lat: 38.51, lon: -97.25 }];
  shopLocalUpstream.pages = { [PAGE]: `<h1>${NAME}</h1><p>$64.99</p>` };
  shopLocalUpstream.search = {
    model: 'claude-sonnet-5-5',
    search: async () => ({
      listings: [{ storeName: 'Fabrikam Feed & Pet', storeWebsite: 'https://fabrikamfeed.example', url: PAGE, title: NAME, priceText: '$64.99' }],
      usage: { model: 'claude-sonnet-5-5', searches: 1, fetches: 0, inputTokens: 1, outputTokens: 1 },
    }),
  };
  // Every six weeks; the last five weeks ago.
  const shipments: AmazonShipment[] = [119, 77, 35].map((days, index) => ({
    orderId: `111-000000${index}-0000000`,
    orderDate: addDaysISO(today, -days),
    shipDate: addDaysISO(today, -days),
    items: [{ name: NAME, asin: 'B000TEST01', quantity: 1, unitPriceCents: 6_999, shippingCents: 0, discountCents: 0 }],
    totalCents: 6_999,
  }));
  await api('import/amazon/commit', { shipments });
  await api('shop-local/run', {});
});

describe('Plan › Local shopping › Coming up', () => {
  test('due in a week and cheaper locally: said with what was paid, stock only as the page said — and onto the list', async () => {
    const user = userEvent.setup();
    render(<ShopLocalPage onOpenSettings={vi.fn()} />);
    const coming = await screen.findByRole('list', { name: 'Coming up' });
    expect(coming).toHaveTextContent(`${NAME}Fabrikam Feed & Pet: $64.99 — you paid $69.99 last time ($5.00 less).`);
    expect(coming).toHaveTextContent(`Usually bought again around ${formatShortDate(addDaysISO(today, 7))} · Its page doesn’t say whether they have it on hand`);
    expect(coming).not.toHaveTextContent(/in stock/i);

    await user.click(within(coming).getByRole('button', { name: `Add ${NAME} to your list` }));
    expect(await within(coming).findByRole('button', { name: `${NAME} is on your list` })).toBeDisabled();
    expect(await screen.findByRole('list', { name: 'Stops' })).toHaveTextContent('Fabrikam Feed & Pet');
  }, 30_000);
});
