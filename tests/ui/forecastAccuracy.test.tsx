import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test } from 'vitest';
import { App } from '../../src/App';
import { createAccount } from '../../src/db/accountRepo';
import { bulkCreateTransactions } from '../../src/db/transactionRepo';
import { addDaysISO, addMonthsISO, formatMonthYear, monthStartISO, todayISO } from '../../src/services/dateUtils';
import { completeMonthsBefore } from '../../src/services/forecastAccuracy';
import { db } from '../support/testDb';
import { goTo } from '../support/navigate';

/**
 * A perfectly regular invented household on checking, 15 months of it: pay
 * every 14 days from a fixed Friday, rent on the 3rd, the phone on the 15th
 * (due days ≤ 28, so every month has them). Nothing else — so the forecast,
 * judged on the last three whole months, was right to the cent whatever
 * today is.
 */
let checking = 0;
beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  const today = todayISO();
  checking = await createAccount({ name: 'Checking', startingBalanceCents: 400_000, startingBalanceDate: today, createdAt: new Date().toISOString() });
  const tx = (date: string, amountCents: number, description: string, category: string) =>
    ({ accountId: checking, date, description, amountCents, category, source: 'simplefin' as const, createdAt: new Date().toISOString() });
  const from = addMonthsISO(monthStartISO(today), -15);
  const rows = [];
  for (let date = '2024-01-05'; date <= today; date = addDaysISO(date, 14)) {
    if (date >= from) rows.push(tx(date, 210_000, 'DEPOSIT ACH ACME PAYROLL TYPE: PAYROLL ID: 1234567890 CO: ACME PAYROLL', 'Income'));
  }
  for (let month = from; month <= today; month = addMonthsISO(month, 1)) {
    const rent = `${month.slice(0, 7)}-03`;
    const phone = `${month.slice(0, 7)}-15`;
    if (rent <= today) rows.push(tx(rent, -150_000, 'WITHDRAWAL ACH BIG RENT TYPE: PAYMENT ID: 1234567890 CO: BIG RENT', 'Housing'));
    if (phone <= today) rows.push(tx(phone, -8_000, 'WITHDRAWAL ACH PHONE CO TYPE: PAYMENT ID: 1234567890 CO: PHONE CO', 'Phone & Internet'));
  }
  await bulkCreateTransactions(rows);
});

async function openCard() {
  const user = userEvent.setup();
  render(<App />);
  await goTo(user, 'Plan', 'Forecast');
  const card = await screen.findByRole('region', { name: 'How right was the forecast?' });
  // Worked out after the page has drawn.
  await within(card).findByRole('table', { name: 'Forecast against what happened' }, { timeout: 10_000 });
  return card;
}

describe('Forecast page — how right was the forecast?', () => {
  test('the last three whole months: expected beside actual, and one plain sentence', async () => {
    const card = await openCard();
    const rows = within(within(card).getByRole('table')).getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getAllByRole('cell')[0]!.textContent)).toEqual(
      completeMonthsBefore(todayISO(), 3).map((month) => formatMonthYear(`${month}-01`)),
    );
    for (const row of rows) {
      const [, expected, actual, offBy] = within(row).getAllByRole('cell');
      // Nothing irregular happened, so the forecast was right to the cent.
      expect(expected!.textContent).toBe(actual!.textContent);
      expect(offBy).toHaveTextContent('$0.00');
    }
    expect(card).toHaveTextContent('Over the last 3 months the forecast was within $0.00 of the real month-end balance on average.');
  });

  test('a month with an account connected after it began is not checked, and says why', async () => {
    const card2 = await createAccount({ name: 'Northwind Card', startingBalanceCents: -50_000, startingBalanceDate: todayISO(), createdAt: new Date().toISOString() });
    await bulkCreateTransactions([
      { accountId: card2, date: todayISO(), description: 'DEBIT CARD HY-VEE 1234 MAPLE GROVES KS', amountCents: -4_000, category: 'Groceries', source: 'simplefin' as const, createdAt: '' },
    ]);
    const card = await openCard();
    const rows = within(within(card).getByRole('table')).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row).toHaveTextContent('Not checked: an account was connected later');
    expect(card).toHaveTextContent('There isn’t enough history before these months to check yet.');
  });
});
