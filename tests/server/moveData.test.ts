import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { Db } from '../../server/db/client';
import { migrate } from '../../server/db/migrate';
import { moveData, MoveRefused } from '../../server/db/moveData';
import { createPgliteDb, openPgliteDb } from '../../server/db/pglite';

/** Creating databases (one of them on disk) and migrating them takes seconds when the whole suite runs at once. */
const SLOW = 120_000;
const folder = () => join(mkdtempSync(join(tmpdir(), 'budget-move-')), 'data');

/** Every byte value, so a picture that doesn't survive the trip byte for byte is caught. */
const PICTURE = new Uint8Array(Array.from({ length: 512 }, (_, i) => i % 256));

/** A source database with at least one row in every table, and values that are easy to get wrong in a copy. */
async function seededSource(): Promise<Db> {
  const db = createPgliteDb();
  await migrate(db);
  await db.exec(`
    INSERT INTO accounts (id, name, starting_balance_cents, starting_balance_date, simplefin_id, kind, apr_bps, minimum_payment_cents, kind_source) VALUES
      (1, 'Acme Bank – Checking (1234)', 523417, '2026-01-31', 'ACT-1', 'deposit', NULL, NULL, 'inferred'),
      (7, 'Northwind Card (9876)', -9007199254740, '2026-02-28', NULL, 'debt', 2499, 3500, 'user');
    INSERT INTO import_batches (id, account_id, file_name) VALUES (3, 7, 'statement.qfx');
    INSERT INTO transactions (id, account_id, date, description, amount_cents, category, source, import_hash, bank_meta, import_batch_id) VALUES
      (10, 1, '2026-03-08', 'DEBIT CARD CORNER MARKET MAPLE GROVES KS', -4599, 'Groceries', 'simplefin', 'sf:1', '{"payee": "Corner Market", "mcc": "5411"}', NULL),
      (11, 1, '2026-11-01', 'ACME CORP PAYROLL', 250000, NULL, 'simplefin', 'sf:2', NULL, NULL),
      (12, 7, '2025-12-31', 'NEW YEAR''S EVE DINNER "QUOTED" \\ BACKSLASH', -12345, 'Dining & Takeout', 'import', 'ofx:A1', NULL, 3);
    INSERT INTO recurring_rules (id, account_id, description, amount_cents, category, frequency, start_date, end_date, purpose) VALUES
      (4, 1, 'Rent', -150000, 'Housing', '{"kind": "monthly", "dayOfMonth": 1}', '2026-01-01', NULL, NULL),
      (5, 1, 'Pat''s birthday', -5000, 'Gifts', '{"kind": "monthly", "dayOfMonth": 14, "everyNMonths": 12}', '2026-06-14', NULL, 'occasion');
    INSERT INTO recurring_exceptions (rule_id, original_date, kind, override) VALUES (4, '2026-04-01', 'override', '{"amountCents": -155000}');
    INSERT INTO settings (key, value) VALUES ('app-settings', '{"lowBalanceThresholdCents": 25000, "aiModel": "claude-opus-5-5"}'), ('ai-prompts', '{"insights": "Write for a teenager."}');
    INSERT INTO simplefin_sync_runs (trigger, status, imported, message) VALUES ('scheduled', 'ok', 3, NULL), ('manual', 'error', 0, 'Unexpected error during sync.');
    INSERT INTO alert_runs (id, run_date, trigger, status, alert_count) VALUES (2, '2026-10-12', 'scheduled', 'sent', 2);
    INSERT INTO alert_log (key, run_id) VALUES ('low|1|2026-10-20', 2);
    INSERT INTO desktop_notices (key, shown_at) VALUES ('day|2026-10-20', '2026-10-20 07:00:00.123456+00'), ('low|1|2026-10-20', '2026-10-20 07:00:00.123456+00');
    INSERT INTO category_amount_rules (description_key, amount_cents, category) VALUES ('WITHDRAWAL ACH KIDCARD', -599, 'Subscriptions & Streaming');
    INSERT INTO ai_description_categories (description_key, merchant, category, confidence, model, corrected_by_user) VALUES
      ('DEBIT CARD CORNER MARKET MAPLE GROVES KS', 'Corner Market', 'Groceries', 0.95, 'claude-opus-5-5', false);
    INSERT INTO ai_reports (status, period_start, period_end, model, payload, usage, account_ids) VALUES ('ok', '2026-09-01', '2026-09-30', 'claude-opus-5-5', '{"narrative": {"summary": "Fine."}}', '{"inputTokens": 10}', ARRAY[1, 7]);
    INSERT INTO ai_weekly_assessments (week, prompt_key, assessment, model) VALUES ('2026-W41', '', '{"headline": "Steady"}', 'claude-opus-5-5');
    INSERT INTO chat_conversations (id, title, status, step, lookup_names) VALUES (9, 'Groceries in March?', 'error', 'reading', ARRAY['find_transactions', 'calculate']);
    INSERT INTO chat_messages (conversation_id, role, content, mood) VALUES (9, 'user', '[{"type": "text", "text": "How much on groceries?"}]', NULL), (9, 'assistant', '[{"type": "text", "text": "$45.99."}]', 'pleased');
    INSERT INTO budget_emails (budget_id, key, status, attempts, updated_at) VALUES ('b-lunch', 'day|2026-10-12', 'sent', 1, '2026-10-12 07:00:00+00');
  `);
  await db.query(
    `INSERT INTO receipts (source_file, source_size, source_mtime_ms, content_hash, image, status, merchant, receipt_date, total_cents, items, confidence, transaction_id, match_source)
     VALUES ('IMG_0001.HEIC', 512, 1760000000000, 'hash-1', $1, 'read', 'Corner Market', '2026-03-08', 4599, '[{"description": "Whole milk", "amountCents": 4599}]', 0.9, 10, 'auto')`,
    [PICTURE],
  );
  // Cal's picture: invented bytes, never anyone's photo.
  await db.query(`INSERT INTO cal_media (slot, kind, mime, bytes, sha256) VALUES ('photo', 'photo', 'image/jpeg', $1, 'abc123'), ('idle', 'clip', 'video/webm', $2, 'def456')`, [
    PICTURE,
    new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 1, 2, 3]),
  ]);
  // A product from that receipt's line (a decimal size must arrive exactly), and an imported Amazon order.
  await db.exec(`
    INSERT INTO receipt_imports (id, kind, file_name) VALUES (2, 'amazon', 'Order History.csv');
    INSERT INTO receipts (source_file, source_size, source_mtime_ms, content_hash, status, merchant, receipt_date, total_cents, items, confidence, source, import_id)
      VALUES ('Amazon order 111-2222222-3333333', 0, 0, 'amazon:111-2222222-3333333:2026-03-09', 'read', 'Amazon', '2026-03-09', 7489, '[]', 1, 'amazon', 2);
    INSERT INTO products (id, name, brand, size_value, size_unit, gtin, category, edited_by_user) VALUES (5, 'Whole Milk', 'Contoso Dairy', 0.5, 'gal', '00036000291452', 'Groceries', true);
    INSERT INTO product_keys (key, product_id) VALUES ('gtin:00036000291452', 5), ('name:contoso-dairy|milk-whole|volume1890|', 5);
    INSERT INTO receipt_line_products (receipt_id, line_no, product_id, linked_by) VALUES (1, 0, 5, 'user');
    INSERT INTO local_stores (id, osm_id, name, shop_type, website, lat, lon) VALUES (4, 'node/1', 'Fabrikam Feed & Pet', 'pet', 'https://fabrikamfeed.example', 38.512345, -97.25);
    INSERT INTO shop_research (product_id, status, requested_by, expires_at) VALUES (5, 'done', 'auto', '2026-10-31 00:00:00+00');
    INSERT INTO shop_lookups (product_id, month, model, searches, input_tokens, output_tokens, ok) VALUES (5, '2026-10', 'claude-sonnet-5-5', 2, 12000, 800, true);
    INSERT INTO product_listings (product_id, store_id, store_name, url, title, price_text) VALUES (5, 4, 'Fabrikam Feed & Pet', 'https://fabrikamfeed.example/p/1', 'Whole Milk ½ gal', '$3.49');
    INSERT INTO shopping_list (product_id, status, store_id, not_this) VALUES (5, 'to-buy', 4, ARRAY[10, 11]);
    INSERT INTO product_feedback (product_id, saved) VALUES (5, true);
  `);
  // Sequences moved on by use, so continuing exactly where they stopped is visible.
  await db.query(`SELECT nextval('chat_activity'), nextval('chat_activity'), nextval('chat_activity')`);
  await db.query(`SELECT setval(pg_get_serial_sequence('accounts', 'id'), 7)`);
  await db.query(`SELECT setval(pg_get_serial_sequence('transactions', 'id'), 12)`);
  return db;
}

const tableNames = async (db: Db) =>
  (await db.query<{ name: string }>(`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations' ORDER BY tablename`)).rows.map(
    (row) => row.name,
  );

describe('moving the data into a data folder', () => {
  test('every table, every row, exactly: dates, big amounts, json, pictures, and sequences that continue', async () => {
    const source = await seededSource();
    const tables = await tableNames(source);
    // The fixture really covers every table.
    for (const table of tables) expect((await source.query<{ n: number }>(`SELECT count(*)::integer AS n FROM ${table}`)).rows[0]!.n, table).toBeGreaterThan(0);

    const target = await openPgliteDb(folder());
    const log: string[] = [];
    const report = await moveData(source, target, (line) => log.push(line));
    expect(report.tables.map((table) => table.name).sort()).toEqual(tables);
    // Parents before children.
    const at = (name: string) => report.tables.findIndex((table) => table.name === name);
    expect(at('accounts')).toBeLessThan(at('import_batches'));
    expect(at('import_batches')).toBeLessThan(at('transactions'));
    expect(at('transactions')).toBeLessThan(at('receipts'));
    expect(at('chat_conversations')).toBeLessThan(at('chat_messages'));
    expect(log.at(-1)).toContain(`checked: row counts, cents per account and every row's contents match in all ${tables.length} tables`);
    expect(at('receipts')).toBeLessThan(at('receipt_line_products'));
    expect(at('products')).toBeLessThan(at('product_keys'));

    // Values that a careless copy gets wrong.
    expect((await target.query(`SELECT date::text, amount_cents::text, description, bank_meta FROM transactions ORDER BY id`)).rows).toEqual([
      { date: '2026-03-08', amount_cents: '-4599', description: 'DEBIT CARD CORNER MARKET MAPLE GROVES KS', bank_meta: { payee: 'Corner Market', mcc: '5411' } },
      { date: '2026-11-01', amount_cents: '250000', description: 'ACME CORP PAYROLL', bank_meta: null },
      { date: '2025-12-31', amount_cents: '-12345', description: `NEW YEAR'S EVE DINNER "QUOTED" \\ BACKSLASH`, bank_meta: null },
    ]);
    expect((await target.query(`SELECT starting_balance_cents::text AS c FROM accounts WHERE id = 7`)).rows[0]).toEqual({ c: '-9007199254740' });
    expect((await target.query(`SELECT size_value::text AS v FROM products WHERE id = 5`)).rows[0]).toEqual({ v: '0.5' });
    const { rows: pictures } = await target.query<{ image: Uint8Array }>('SELECT image FROM receipts');
    expect(Buffer.from(pictures[0]!.image).equals(Buffer.from(PICTURE))).toBe(true);

    // New rows carry on where the old ones stopped.
    expect((await target.query<{ id: number }>(`INSERT INTO accounts (name, starting_balance_cents, starting_balance_date) VALUES ('Next', 0, '2026-10-17') RETURNING id`)).rows[0]!.id).toBe(8);
    expect((await target.query<{ id: number }>(`INSERT INTO transactions (account_id, date, description, amount_cents, source) VALUES (1, '2026-10-17', 'NEXT', -1, 'manual') RETURNING id`)).rows[0]!.id).toBe(13);
    expect((await target.query<{ v: string }>(`SELECT nextval('chat_activity')::text AS v`)).rows[0]!.v).toBe(String(Number((await source.query<{ v: string }>(`SELECT last_value::text AS v FROM chat_activity`)).rows[0]!.v) + 1));

    // The source was only read.
    expect((await source.query<{ n: number }>('SELECT count(*)::integer AS n FROM accounts')).rows[0]!.n).toBe(2);
    await target.close();
    await source.close();
  }, SLOW);

  test('a copy that differs by one cent fails the checks, and nothing is kept', async () => {
    const source = await seededSource();
    const real = createPgliteDb();
    // A target that changes one amount on the way in, as a broken copy would.
    const tampered: Db = {
      ...real,
      transaction: (work) =>
        real.transaction((tx) =>
          work({
            query: (sql, params) =>
              tx.query(sql, sql.startsWith('INSERT INTO "transactions"') ? params?.map((value) => (value === '-4599' ? '-4598' : value)) : params),
          }),
        ),
    };
    await expect(moveData(source, tampered)).rejects.toThrow(/Check failed for transactions \(amount_cents by account\)/);
    expect((await real.query<{ n: number }>('SELECT count(*)::integer AS n FROM transactions')).rows[0]!.n).toBe(0);
    await Promise.all([source.close(), real.close()]);
  }, SLOW);

  test('never into a database that has data: nothing is copied', async () => {
    const source = await seededSource();
    const target = createPgliteDb();
    await migrate(target);
    await expect(moveData(source, target)).rejects.toThrow(MoveRefused);
    await expect(moveData(source, target)).rejects.toThrow(/already has data in it/);
    expect((await target.query<{ n: number }>('SELECT count(*)::integer AS n FROM accounts')).rows[0]!.n).toBe(0);
    await Promise.all([source.close(), target.close()]);
  }, SLOW);

  test('a source the app hasn’t updated yet is refused, with what to do', async () => {
    const source = await seededSource();
    await source.query(`DELETE FROM schema_migrations WHERE name = (SELECT max(name) FROM schema_migrations)`);
    const target = createPgliteDb();
    await expect(moveData(source, target)).rejects.toThrow(/out of date .* Start the app once on it/);
    await Promise.all([source.close(), target.close()]);
  }, SLOW);
});
