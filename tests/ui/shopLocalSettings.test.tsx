import { readFileSync, writeFileSync } from 'node:fs';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { SettingsModal } from '../../src/components/settings/SettingsModal';
import { getSettings, saveSettings } from '../../src/db/settingsRepo';
import { ProductSearchError } from '../../server/shopLocal/webSearch';
import { DEFAULT_SHOP_LOCAL } from '../../src/services/shopLocalSettings';
import type { ShopLocalArea } from '../../src/types';
import { bedrockUpstream, getTestBackend, shopLocalUpstream } from '../support/backend';
import { db } from '../support/testDb';

const AREA: ShopLocalArea = { query: 'Maple Groves, KS', label: 'Maple Groves, Contoso County, Kansas, United States', city: 'Maple Groves', state: 'Kansas', lat: 38.5, lon: -97.25 };

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  writeFileSync((await getTestBackend()).envPath, 'AWS_BEARER_TOKEN_BEDROCK=bedrock-token-0123456789\n');
  shopLocalUpstream.locate = async () => AREA;
  shopLocalUpstream.stores = async () => [
    { osmId: 'node/1', name: 'Fabrikam Feed & Pet', lat: 38.51, lon: -97.25 },
    { osmId: 'node/2', name: 'Contoso Hardware', lat: 38.52, lon: -97.25 },
  ];
});

/** The section, once Settings has loaded. */
const shopLocal = async () => within(await screen.findByRole('group', { name: 'Shop Local' }));

describe('Settings › Shop Local', () => {
  test('off at first; turned on, the area found (only on Find) and saved with the form; then the stores near it', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<SettingsModal onClose={onClose} section="shop" />);
    const section = await shopLocal();
    expect(section.getByRole('checkbox', { name: /Find local stores that sell what you buy/ })).not.toBeChecked();
    expect(section.getByText(/never prices, dates, where you bought it/)).toBeInTheDocument();

    await user.click(section.getByRole('checkbox', { name: /Find local stores that sell what you buy/ }));
    await user.type(section.getByLabelText('Shopping area'), 'Maple Groves, KS');
    expect(shopLocalUpstream.calls.locate).toEqual([]);
    await user.click(section.getByRole('button', { name: 'Find' }));
    expect(await section.findByText(`Around ${AREA.label}`)).toBeInTheDocument();
    expect(shopLocalUpstream.calls.locate).toEqual(['Maple Groves, KS']);
    await user.selectOptions(section.getByLabelText('Within'), '10 miles');

    // A cheaper local price for something coming up is mentioned in the email alerts unless this is unticked.
    const email = section.getByRole('checkbox', { name: /Mention it in my email alerts/ });
    expect(email).toBeChecked();
    await user.click(email);

    // Find stores now saves what's on screen first: the lookup uses the saved area.
    await user.click(section.getByRole('button', { name: 'Find stores now' }));
    expect(await section.findByRole('status')).toHaveTextContent('Found 2 stores within 10 miles.');
    expect(section.getByText(/^2 stores within 10 miles \(looked up/)).toBeInTheDocument();
    expect(shopLocalUpstream.calls.stores).toEqual([{ lat: AREA.lat, lon: AREA.lon, miles: 10 }]);
    await waitFor(async () => expect((await getSettings()).shopLocal).toMatchObject({ enabled: true, area: AREA, radiusMiles: 10, monthlyLookups: 30, emailDeals: false }));
  });

  test('an untouched form never writes Shop Local’s defaults', async () => {
    await saveSettings({ lowBalanceThresholdCents: 25_000 });
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<SettingsModal onClose={onClose} section="shop" />);
    await shopLocal();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect((await getSettings()).shopLocal).toBeUndefined();
  });

  test('the web search key is saved for lookups only — the AI service in use stays Bedrock', async () => {
    bedrockUpstream.handler = async () => Response.json({ data: [{ id: 'claude-sonnet-5-5', type: 'model', display_name: 'Claude Sonnet 5.5', created_at: '2026-01-01T00:00:00Z' }], has_more: false });
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="shop" />);
    const section = await shopLocal();
    await user.type(await section.findByLabelText('Anthropic API key (for web search)'), 'sk-ant-search-0123456789');
    await user.click(section.getByRole('button', { name: 'Save web search key' }));
    await waitFor(async () => expect(readFileSync((await getTestBackend()).envPath, 'utf8')).toMatch(/^ANTHROPIC_API_KEY=sk-ant-search-0123456789$/m));
    expect(readFileSync((await getTestBackend()).envPath, 'utf8')).toMatch(/^AI_PROVIDER=bedrock$/m);
    expect(document.body.textContent).not.toContain('sk-ant-search');
  });

  describe('saying what happened', () => {
    const turnedOn = async () => saveSettings({ ...(await getSettings()), shopLocal: { ...DEFAULT_SHOP_LOCAL, enabled: true, area: AREA, radiusMiles: 25 } });

    test('REGRESSION: Find stores now says it is working, then what it found — every time, even when the count is the same as before', async () => {
      await turnedOn();
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      const user = userEvent.setup();
      render(<SettingsModal onClose={vi.fn()} section="shop" />);
      const section = await shopLocal();
      await user.click(await section.findByRole('button', { name: 'Find stores now' }));
      expect(await section.findByRole('status')).toHaveTextContent('Found 2 stores within 25 miles.');

      // The second time the line above it reads exactly the same, so the click has to show for itself.
      const stores = shopLocalUpstream.stores;
      shopLocalUpstream.stores = async (...args) => {
        await held;
        return stores(...args);
      };
      await user.click(section.getByRole('button', { name: 'Find stores now' }));
      expect(await section.findByRole('button', { name: 'Finding stores…' })).toBeDisabled();
      expect(section.queryByRole('status')).not.toBeInTheDocument();
      release();
      expect(await section.findByRole('status')).toHaveTextContent('Found 2 stores within 25 miles.');
      expect(shopLocalUpstream.calls.stores).toHaveLength(2);
    });

    test('none found: says so, and what to try', async () => {
      await turnedOn();
      shopLocalUpstream.stores = async () => [];
      const user = userEvent.setup();
      render(<SettingsModal onClose={vi.fn()} section="shop" />);
      const section = await shopLocal();
      await user.click(await section.findByRole('button', { name: 'Find stores now' }));
      expect(await section.findByRole('status')).toHaveTextContent('No stores came up within 25 miles. Try a wider distance.');
    });

    test('nothing to look up yet: says where products come from — and that a receipt read before products were kept needs Read again', async () => {
      await turnedOn();
      const backend = await getTestBackend();
      render(<SettingsModal onClose={vi.fn()} section="shop" />);
      const section = await shopLocal();
      expect(await section.findByText(/Nothing to look up yet\. Products come from receipt pictures .* and Amazon orders/)).toBeInTheDocument();
      expect(section.queryByText(/Read again/)).not.toBeInTheDocument();

      await backend.db.query(
        `INSERT INTO receipts (source_file, source_size, source_mtime_ms, content_hash, status, merchant, items) VALUES ('older.jpg', 10, 0, 'older', 'read', 'Corner Market', '[]')`,
      );
      // Look up now, with web search ready: nothing was waiting (no products), and it says so.
      shopLocalUpstream.search = {
        model: 'claude-sonnet-5-5',
        search: async () => {
          throw new Error('nothing should be looked up');
        },
      };
      const user = userEvent.setup();
      await user.click(section.getByRole('button', { name: 'Find stores now' }));
      expect(await section.findByText(/1 receipt was read before products were kept: open it on the Receipts page and choose Read again/)).toBeInTheDocument();
      await user.click(await section.findByRole('button', { name: 'Look up now' }));
      expect(await section.findByRole('status')).toHaveTextContent('Nothing was waiting to be looked up.');
    });

    /** Products to look up (an Amazon import: no model needed). */
    const buy = async (names: string[]) => {
      const shipments = names.map((name, index) => ({
        orderId: `111-000000${index}-0000000`,
        orderDate: '2026-09-02',
        shipDate: '2026-09-03',
        items: [{ name, asin: `B000TEST0${index}`, quantity: 1, unitPriceCents: 1_000 * (index + 1), shippingCents: 0, discountCents: 0 }],
        totalCents: 1_000 * (index + 1),
      }));
      await (await getTestBackend()).app.fetch(
        new Request('http://localhost/api/import/amazon/commit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shipments }) }),
      );
    };
    const usage = { model: 'claude-sonnet-5-5', searches: 1, fetches: 0, inputTokens: 100, outputTokens: 10 };

    test('REGRESSION: a failed lookup is said as one, and after it Look up now still says what happened (the last problem stays on screen for good)', async () => {
      await turnedOn();
      await buy(['Dog Food 30 lb']);
      shopLocalUpstream.search = {
        model: 'claude-sonnet-5-5',
        search: async () => {
          throw new ProductSearchError('The web search did not answer.', usage);
        },
      };
      const user = userEvent.setup();
      render(<SettingsModal onClose={vi.fn()} section="shop" />);
      const section = await shopLocal();
      await user.click(await section.findByRole('button', { name: 'Look up now' }));
      // Failed lookups count toward the month, but they aren't "looked up".
      expect(await section.findByRole('status')).toHaveTextContent("1 lookup didn't work. It's tried again tomorrow.");
      expect(section.getByText(/Last problem: The web search did not answer\./)).toBeInTheDocument();

      // The failed one waits a day; nothing else is waiting — and that is said, though the last problem is still shown.
      await user.click(section.getByRole('button', { name: 'Look up now' }));
      await waitFor(() => expect(section.getByRole('status')).toHaveTextContent('Nothing was waiting to be looked up.'));
    });

    test('REGRESSION: with this month’s lookups used up, it says so — not that nothing was waiting', async () => {
      await saveSettings({ ...(await getSettings()), shopLocal: { ...DEFAULT_SHOP_LOCAL, enabled: true, area: AREA, radiusMiles: 25, monthlyLookups: 1 } });
      await buy(['Dog Food 30 lb', 'Cat Litter 20 lb']);
      shopLocalUpstream.search = { model: 'claude-sonnet-5-5', search: async () => ({ listings: [], usage }) };
      const user = userEvent.setup();
      render(<SettingsModal onClose={vi.fn()} section="shop" />);
      const section = await shopLocal();
      await user.click(await section.findByRole('button', { name: 'Look up now' }));
      expect(await section.findByRole('status')).toHaveTextContent('Looked up 1 product.');
      expect(section.getByRole('status')).toHaveTextContent("This month's 1 lookup is used up: 1 more waits for next month.");

      await user.click(section.getByRole('button', { name: 'Look up now' }));
      await waitFor(() => expect(section.getByRole('status')).toHaveTextContent(/^This month's 1 lookup is used up: 1 more waits for next month\.$/));
      expect(shopLocalUpstream.calls.searches).toHaveLength(1);
    });
  });
});
