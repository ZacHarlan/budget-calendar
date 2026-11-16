import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, test } from 'vitest';

const dir = new URL('../../server/migrations/', import.meta.url);
const sql = (name: string) => readFileSync(new URL(name, dir), 'utf8');

test('migration 017: a week’s check-in is kept per version of its prompt; ones already written were the built-in prompt’s', async () => {
  const db = new PGlite();
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (name >= '017') break;
    await db.exec(sql(name));
  }
  await db.exec(`INSERT INTO ai_weekly_assessments (week, assessment, model) VALUES ('2026-W40', '{"headline":"Built in"}', 'm')`);
  await db.exec(sql('017_weekly_prompt_key.sql'));
  await db.exec(`INSERT INTO ai_weekly_assessments (week, prompt_key, assessment, model) VALUES ('2026-W40', 'a1b2c3', '{"headline":"Edited"}', 'm')`);
  const { rows } = await db.query<{ prompt_key: string }>(`SELECT prompt_key FROM ai_weekly_assessments WHERE week = '2026-W40' ORDER BY prompt_key`);
  expect(rows).toEqual([{ prompt_key: '' }, { prompt_key: 'a1b2c3' }]);
  await expect(db.exec(`INSERT INTO ai_weekly_assessments (week, prompt_key, assessment, model) VALUES ('2026-W40', '', '{}', 'm')`)).rejects.toThrow();
});
