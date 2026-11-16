import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, test } from 'vitest';

const dir = new URL('../../server/migrations/', import.meta.url);
const sql = (name: string) => readFileSync(new URL(name, dir), 'utf8');

async function before019(): Promise<PGlite> {
  const db = new PGlite();
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (name >= '019') break;
    await db.exec(sql(name));
  }
  return db;
}

test('migration 019: a remembered account becomes a selection of one; a write-up keeps the account it was for', async () => {
  const db = await before019();
  await db.exec(`INSERT INTO accounts (id, name, starting_balance_cents, starting_balance_date) VALUES (7, 'Checking', 0, '2026-01-01')`);
  await db.exec(`INSERT INTO settings (key, value) VALUES ('app-settings', '{"lowBalanceThresholdCents": 5000, "defaultAccountFilter": 7}')`);
  await db.exec(`INSERT INTO ai_reports (id, status, period_start, period_end, model, account_id) VALUES
    (1, 'ok', '2026-01-01', '2026-01-31', 'm', 7),
    (2, 'ok', '2026-01-01', '2026-01-31', 'm', NULL)`);
  await db.exec(sql('019_account_sets.sql'));

  expect((await db.query('SELECT value FROM settings')).rows).toEqual([{ value: { lowBalanceThresholdCents: 5000, defaultAccountFilter: [7] } }]);
  expect((await db.query('SELECT id, account_ids FROM ai_reports ORDER BY id')).rows).toEqual([
    { id: 1, account_ids: [7] },
    { id: 2, account_ids: null },
  ]);
  expect((await db.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_reports' AND column_name = 'account_id'`)).rows).toEqual([]);

  // "All combined" (or nothing remembered) is left as it was.
  const other = await before019();
  await other.exec(`INSERT INTO settings (key, value) VALUES ('app-settings', '{"defaultAccountFilter": "all"}')`);
  await other.exec(sql('019_account_sets.sql'));
  expect((await other.query('SELECT value FROM settings')).rows).toEqual([{ value: { defaultAccountFilter: 'all' } }]);
});
