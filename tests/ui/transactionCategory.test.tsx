import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test } from 'vitest';
import { App } from '../../src/App';
import { descriptionKey } from '../../server/ai/descriptionKey';
import { createAccount } from '../../src/db/accountRepo';
import { bulkCreateTransactions } from '../../src/db/transactionRepo';
import { todayISO } from '../../src/services/dateUtils';
import { getTestBackend } from '../support/backend';
import { db } from '../support/testDb';

const HYVEE = 'DEBIT CARD HY-VEE MAPLE GROVES 1234 MAPLE GROVES KS';
const MINE = 'DEBIT CARD SOME SHOP 99 ELMORE KS';

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  const accountId = await createAccount({
    name: 'Checking', startingBalanceCents: 500_000, startingBalanceDate: todayISO(), createdAt: new Date().toISOString(),
  });
  const tx = (description: string, amountCents: number, category?: string) =>
    ({ accountId, date: todayISO(), description, amountCents, category, source: 'simplefin' as const, createdAt: new Date().toISOString() });
  await bulkCreateTransactions([tx(HYVEE, -8_421), tx(MINE, -2_000, 'Party supplies')]);

  // What an AI report learned: Hy-Vee is Groceries. The user has set no category on it.
  const { db: raw } = await getTestBackend();
  await raw.query(
    `INSERT INTO ai_description_categories (description_key, merchant, category, confidence, model) VALUES ($1, 'Hy-Vee', 'Groceries', 0.95, 'm')`,
    [descriptionKey(HYVEE)],
  );
});

const openEntry = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) => {
  const chip = await screen.findByRole('button', { name });
  await user.click(chip);
  return screen.findByRole('dialog', { name: /transaction/i });
};

describe('a transaction shows the category it counts under', () => {
  test('the calendar shows the AI\'s category, the same one the report counts it under', async () => {
    render(<App />);
    const chip = await screen.findByRole('button', { name: /Hy-Vee/ });
    expect(chip).toHaveTextContent('Groceries');
    expect(chip.getAttribute('title')).toContain('Groceries');
    // The user's own category still wins where they set one.
    expect(await screen.findByRole('button', { name: /Some Shop/ })).toHaveTextContent('Party supplies');
  });

  test('opening it shows that category selected, marked as the AI\'s, and saving adopts it', async () => {
    const user = userEvent.setup();
    render(<App />);
    const dialog = await openEntry(user, /Hy-Vee/);

    const picker = within(dialog).getByLabelText(/category/i);
    expect(picker).toHaveValue('Groceries');
    expect(within(dialog).getByText(/The AI put Hy-Vee in this category/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect((await db.transactions.toArray()).find((t) => t.description === HYVEE)?.category).toBe('Groceries'));
  });

  test('choosing a different category overrides the AI for that one transaction', async () => {
    const user = userEvent.setup();
    render(<App />);
    const dialog = await openEntry(user, /Hy-Vee/);

    await user.selectOptions(within(dialog).getByLabelText(/category/i), 'Healthcare');
    // The "this came from the AI" note goes away once it is no longer the AI's answer.
    expect(within(dialog).queryByText(/The AI put/)).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(async () => expect((await db.transactions.toArray()).find((t) => t.description === HYVEE)?.category).toBe('Healthcare'));
    expect(await screen.findByRole('button', { name: /Hy-Vee/ })).toHaveTextContent('Healthcare');
  });

  test('a transaction the user categorized shows no AI note, and can be cleared', async () => {
    const user = userEvent.setup();
    render(<App />);
    const dialog = await openEntry(user, /Some Shop/);

    const picker = within(dialog).getByLabelText(/category/i);
    expect(picker).toHaveValue('Party supplies'); // a custom one still on offer
    expect(within(dialog).queryByText(/The AI put/)).not.toBeInTheDocument();

    await user.selectOptions(picker, '— none —');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect((await db.transactions.toArray()).find((t) => t.description === MINE)?.category).toBeUndefined());
  });

  test('the picker offers the canonical categories, not free text', async () => {
    const user = userEvent.setup();
    render(<App />);
    const dialog = await openEntry(user, /Hy-Vee/);
    const picker = within(dialog).getByLabelText(/category/i);

    expect(picker.tagName).toBe('SELECT');
    for (const expected of ['Groceries', 'Fuel', 'Subscriptions & Streaming', 'Party supplies']) {
      expect(within(picker).getByRole('option', { name: expected })).toBeInTheDocument();
    }
  });
});
