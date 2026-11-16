import { createHash } from 'node:crypto';
import { addDaysISO, addMonthsISO, fromISODate, monthStartISO } from '../../src/services/dateUtils';
import type { ISODate, RecurringRule } from '../../src/types';
import type { Db } from '../db/client';
import { linkReceiptLines } from '../receipts/products';
import type { Repos } from '../repos';
import { buildDemoData } from './demoData';
import { seedDemoShopLocal } from './demoShopLocal';
import { receiptSvg } from './receiptImage';

/**
 * Writes the demo household (see demoData) into an empty database: accounts
 * anchored on today's balances like a bank sync, two years of transactions
 * already categorized (so every report works without the AI), receipts with
 * their pictures, matched to their purchases, and settings with a budget.
 */
export async function seedDemo(db: Db, repos: Repos, today: ISODate): Promise<void> {
  const data = buildDemoData(today);
  const createdAt = `${today}T08:00:00.000Z`;
  const ids = new Map<string, number>();
  for (const account of data.accounts) {
    ids.set(
      account.key,
      await repos.createAccount({
        name: account.name,
        kind: account.kind,
        ...(account.aprBps !== undefined && { aprBps: account.aprBps }),
        ...(account.minimumPaymentCents !== undefined && { minimumPaymentCents: account.minimumPaymentCents }),
        startingBalanceCents: account.balanceCents,
        startingBalanceDate: today,
        createdAt,
      }),
    );
  }
  await repos.bulkCreateTransactions(
    data.transactions.map((tx, i) => ({
      accountId: ids.get(tx.account)!,
      date: tx.date,
      description: tx.description,
      amountCents: tx.amountCents,
      category: tx.category,
      source: 'simplefin' as const,
      importHash: `demo:${i}`,
      createdAt,
    })),
  );

  // The regular money in and out, saved as recurring so the calendar and forecast project them; the rest
  // (utilities, subscriptions) is left for the app to find in the history, as it would with real data.
  const checking = ids.get('checking')!;
  const lastPayday = addDaysISO(today, -((fromISODate(today).getDay() + 2) % 7));
  const since = addMonthsISO(monthStartISO(today), -6);
  const monthly = (description: string, amountCents: number, category: string, day: number): Omit<RecurringRule, 'id'> => ({
    accountId: checking, description, amountCents, category, frequency: { kind: 'monthlyDay', day }, startDate: since, createdAt,
  });
  await repos.createRules([
    { accountId: checking, description: 'Paycheck — Northwind Logistics', amountCents: 288_462, category: 'Income', frequency: { kind: 'weekly', intervalWeeks: 2 }, startDate: lastPayday, createdAt },
    monthly('Rent — Oakmont Property', -162_500, 'Housing', 1),
    monthly('Transfer to savings', -50_000, 'Transfers', 2),
    monthly('Car insurance — Keystone Mutual', -13_240, 'Insurance', 5),
    monthly('Internet — Brightwave', -6_999, 'Phone & Internet', 12),
    monthly('Car loan payment', -42_500, 'Transfers', 15),
    monthly('Phone — T-Mobile', -7_500, 'Phone & Internet', 20),
    monthly('Lakeshore Mastercard payment', -30_000, 'Credit Card Payments', 22),
    monthly('Student loan payment', -28_500, 'Transfers', 25),
    monthly('Summit Visa payment', -75_000, 'Credit Card Payments', 27),
  ]);

  const { rows } = await db.query<{ id: number; import_hash: string }>(`SELECT id, import_hash FROM transactions WHERE import_hash LIKE 'demo:%'`);
  const transactionId = new Map(rows.map((row) => [Number(row.import_hash.slice(5)), row.id]));
  for (const [n, receipt] of data.receipts.entries()) {
    // A plain Uint8Array (as receiptService stores pictures): the driver checks the type, and an encoder's may come from another realm.
    const picture = new Uint8Array(new TextEncoder().encode(receiptSvg(receipt)));
    const { rows: inserted } = await db.query<{ id: number }>(
      `INSERT INTO receipts (source_file, source_size, source_mtime_ms, content_hash, image, status, merchant, receipt_date, total_cents, subtotal_cents,
                             tax_cents, items, confidence, transaction_id, match_source, model, read_at)
       VALUES ($1, $2, $3, $4, $5, 'read', $6, $7::date, $8, $9, $10, $11::jsonb, 0.97, $12, 'auto', 'Demo data', now()) RETURNING id`,
      [
        `IMG_${3100 + n * 7}.HEIC`,
        picture.length,
        Date.parse(`${receipt.date}T18:00:00Z`),
        createHash('sha256').update(picture).digest('hex'),
        picture,
        receipt.merchant,
        receipt.date,
        receipt.totalCents,
        receipt.subtotalCents,
        receipt.taxCents,
        JSON.stringify(receipt.items),
        transactionId.get(receipt.transaction) ?? null,
      ],
    );
    // Each product line linked to its product, as a reading would (Shop Local).
    await linkReceiptLines(db, inserted[0]!.id, receipt.items, receipt.merchant, new Map());
  }

  const shopLocal = await seedDemoShopLocal(db, today);

  await repos.saveSettings({
    lowBalanceThresholdCents: 50_000,
    // Shop Local, on, around a made-up town (nothing is looked up in the demo).
    shopLocal,
    // Nothing in the demo calls the AI by itself; reports and chat still work when asked.
    autoCategorize: false,
    // Checking, where the money comes and goes: "All combined" would net the loans against it.
    defaultAccountFilter: [checking],
    budgets: [{ id: 'eating-out', name: 'Eating out', monthlyLimitCents: 35_000, rule: { categories: ['Dining & Takeout', 'Coffee'] }, email: { enabled: false } }],
  });
}
