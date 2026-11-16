import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, test } from 'vitest';

const dir = new URL('../../server/migrations/', import.meta.url);
const sql = (name: string) => readFileSync(new URL(name, dir), 'utf8');

test('migration 013: earlier imports become batches, one per file per account (rows written together)', async () => {
  const db = new PGlite();
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (name >= '013') break;
    await db.exec(sql(name));
  }
  await db.exec(`
    INSERT INTO accounts (id, name, starting_balance_cents, starting_balance_date) VALUES (1, 'A', 0, '2026-01-01'), (2, 'B', 0, '2026-01-01');
    INSERT INTO transactions (account_id, date, description, amount_cents, source, import_hash, created_at) VALUES
      (1, '2026-01-01', 'X', -1, 'import', 'ofx:1', '2026-09-27 10:00:00'),
      (1, '2026-01-02', 'Y', -2, 'import', 'ofx:2', '2026-09-27 10:00:00'),
      (2, '2026-01-02', 'Y', -2, 'import', 'ofx:2', '2026-09-27 10:05:00'),
      (1, '2026-01-03', 'Z', -3, 'simplefin', 'simplefin:9', '2026-09-27 10:00:00');
  `);
  await db.exec(sql('013_import_batches.sql'));
  const { rows } = await db.query<{ account_id: number; n: number }>(
    'SELECT b.account_id, count(t.id)::integer AS n FROM import_batches b JOIN transactions t ON t.import_batch_id = b.id GROUP BY b.id ORDER BY b.account_id',
  );
  expect(rows).toEqual([{ account_id: 1, n: 2 }, { account_id: 2, n: 1 }]);
  expect((await db.query('SELECT 1 FROM transactions WHERE source = $1 AND import_batch_id IS NOT NULL', ['simplefin'])).rows).toEqual([]);
  await db.close();
});
