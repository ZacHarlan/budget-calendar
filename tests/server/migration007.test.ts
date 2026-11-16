import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, test } from 'vitest';

const dir = new URL('../../server/migrations/', import.meta.url);
const sql = (name: string) => readFileSync(new URL(name, dir), 'utf8');

describe('migration 007 on existing data', () => {
  test('accounts whose kind was corrected by hand keep it; the rest follow the bank', async () => {
    const db = new PGlite();
    for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      if (name >= '007') break;
      await db.exec(sql(name));
    }
    await db.exec(`
      INSERT INTO accounts (name, kind, starting_balance_cents, starting_balance_date) VALUES
        ('Checking', 'deposit', 100000, '2026-09-01'),
        ('Card', 'debt', -50000, '2026-09-01'),
        ('Line of credit at zero, marked a debt by hand', 'debt', 0, '2026-09-01'),
        ('Overdrawn checking, marked "not a debt"', 'deposit', -2000, '2026-09-01');
    `);
    await db.exec(sql('007_kind_source_and_alert_claims.sql'));
    const { rows } = await db.query<{ name: string; kind_source: string }>('SELECT name, kind_source FROM accounts ORDER BY id');
    expect(rows.map((row) => row.kind_source)).toEqual(['inferred', 'inferred', 'user', 'user']);
    await db.close();
  });

  test('only one scheduled email may claim a day', async () => {
    const db = new PGlite();
    for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) await db.exec(sql(name));
    const claim = () => db.query(`INSERT INTO alert_runs (run_date, trigger, status) VALUES ('2026-09-24', 'scheduled', 'sending') ON CONFLICT DO NOTHING RETURNING id`);
    expect((await claim()).rows).toHaveLength(1);
    expect((await claim()).rows).toHaveLength(0);
    // A failed attempt frees the day; a test email never takes it.
    await db.exec(`UPDATE alert_runs SET status = 'error'`);
    expect((await claim()).rows).toHaveLength(1);
    await db.exec(`INSERT INTO alert_runs (run_date, trigger, status) VALUES ('2026-09-24', 'test', 'sent')`);
    await db.close();
  });
});
