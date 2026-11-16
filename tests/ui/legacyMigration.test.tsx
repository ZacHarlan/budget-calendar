import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { LegacyDataBanner } from '../../src/components/migration/LegacyDataBanner';
import { db } from '../support/testDb';

/** Seeds the pre-Postgres IndexedDB exactly as the old app wrote it. */
async function seedLegacyBrowserData() {
  const legacy = new Dexie('budget-calendar');
  legacy.version(1).stores({
    accounts: '++id, name',
    transactions: '++id, accountId, date, [accountId+importHash]',
    recurringRules: '++id, accountId',
    recurringExceptions: '++id, ruleId, [ruleId+originalDate]',
    settings: 'key',
  });
  const accountId = (await legacy.table('accounts').add({
    name: 'Browser Checking', startingBalanceCents: 12_345, startingBalanceDate: '2026-07-01', createdAt: '2026-07-01T00:00:00.000Z',
  })) as number;
  await legacy.table('transactions').bulkAdd([
    { accountId, date: '2026-07-03', description: 'Groceries', amountCents: -5_000, source: 'import', importHash: 'aaaa1111', createdAt: '2026-07-04T00:00:00.000Z' },
    { accountId, date: '2026-07-05', description: 'Paycheck', amountCents: 150_000, category: 'Income', source: 'manual', createdAt: '2026-07-05T00:00:00.000Z' },
  ]);
  await legacy.table('settings').put({ key: 'app-settings', value: { lowBalanceThresholdCents: 30_000 } });
  legacy.close();
}

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  // Neither Node nor this jsdom setup provides localStorage; give the flag a home.
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  });
  await Dexie.delete('budget-calendar');
});
afterEach(() => vi.unstubAllGlobals());

describe('LegacyDataBanner — one-time move from IndexedDB to Postgres', () => {
  test('stays hidden in a browser with no old data, without creating a legacy database', async () => {
    const { container } = render(<LegacyDataBanner />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(container).toBeEmptyDOMElement();
    expect(await Dexie.exists('budget-calendar')).toBe(false);
  });

  test('offers the move, copies everything to the server, keeps the browser copy, and never re-offers', async () => {
    const user = userEvent.setup();
    await seedLegacyBrowserData();
    const first = render(<LegacyDataBanner />);

    expect(await screen.findByText(/1 accounts, 2 transactions, 0 recurring rules/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Move to database' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Moved 1 accounts, 2 transactions');

    expect(await db.accounts.toArray()).toMatchObject([{ name: 'Browser Checking', startingBalanceCents: 12_345 }]);
    expect(await db.transactions.toArray()).toMatchObject([
      { description: 'Groceries', amountCents: -5_000, importHash: 'aaaa1111' },
      { description: 'Paycheck', category: 'Income' },
    ]);
    expect(await Dexie.exists('budget-calendar')).toBe(true); // backup untouched

    first.unmount();
    const second = render(<LegacyDataBanner />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(second.container).toBeEmptyDOMElement();
    await waitFor(async () => expect(await db.accounts.count()).toBe(1));
  });

  test('"Don\'t ask again" dismisses without moving anything', async () => {
    const user = userEvent.setup();
    await seedLegacyBrowserData();
    const { container } = render(<LegacyDataBanner />);
    await user.click(await screen.findByRole('button', { name: "Don't ask again" }));
    expect(container).toBeEmptyDOMElement();
    expect(await db.accounts.count()).toBe(0);
  });
});
