import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, test } from 'vitest';

const dir = new URL('../../server/migrations/', import.meta.url);
const sql = (name: string) => readFileSync(new URL(name, dir), 'utf8');

test('migration 018: edited AI prompts move out of the app settings into their own row', async () => {
  const db = new PGlite();
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (name >= '018') break;
    await db.exec(sql(name));
  }
  await db.exec(`INSERT INTO settings (key, value) VALUES ('app-settings', '{"lowBalanceThresholdCents": 5000, "aiPrompts": {"insights": "Write for a teenager."}}')`);
  await db.exec(sql('018_ai_prompts_row.sql'));
  const { rows } = await db.query<{ key: string; value: unknown }>('SELECT key, value FROM settings ORDER BY key');
  expect(rows).toEqual([
    { key: 'ai-prompts', value: { insights: 'Write for a teenager.' } },
    { key: 'app-settings', value: { lowBalanceThresholdCents: 5000 } },
  ]);

  // Nothing edited: nothing to move, and the settings are left as they were.
  const fresh = new PGlite();
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (name >= '018') break;
    await fresh.exec(sql(name));
  }
  await fresh.exec(`INSERT INTO settings (key, value) VALUES ('app-settings', '{"lowBalanceThresholdCents": 5000}')`);
  await fresh.exec(sql('018_ai_prompts_row.sql'));
  expect((await fresh.query('SELECT key FROM settings')).rows).toEqual([{ key: 'app-settings' }]);
});
