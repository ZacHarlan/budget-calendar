import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, test } from 'vitest';

const dir = new URL('../../server/migrations/', import.meta.url);
const sql = (name: string) => readFileSync(new URL(name, dir), 'utf8');

test('migration 016: what was learned under an X-masked key moves to the new key; the user’s correction wins a collision', async () => {
  const db = new PGlite();
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (name >= '016') break;
    await db.exec(sql(name));
  }
  await db.exec(`
    INSERT INTO ai_description_categories (description_key, merchant, category, confidence, model, corrected_by_user) VALUES
      -- One bill, learned twice: printed id and masked id. Neither corrected: the printed form (already the new key) stays.
      ('ACH PHONE CO ID: ## CO: PHONE CO', 'Phone Co Wireless', 'Phone & Internet', 0.9, 'm', false),
      ('ACH PHONE CO ID: XXXXXX## CO: PHONE CO', 'Phone Co', 'Phone & Internet', 0.95, 'm', false),
      -- Another, where the masked form is the one the user corrected: it wins.
      ('CARD CORNER CAFE ## KS', 'Corner Café', 'Dining & Takeout', 0.8, 'm', false),
      ('CARD CORNER CAFE #XXXXX KS', 'Corner Cafe (mine)', 'Coffee', 1, 'user', true),
      -- Only ever seen masked: simply re-keyed. And words with X stay as they are.
      ('ACH GYM CO ID: XXXX## CO: GYM CO', 'Gym Co', 'Fitness', 0.9, 'm', false),
      ('CARD XXL OUTFITTERS ## KS', 'XXL Outfitters', 'Shopping', 0.9, 'm', false);
  `);
  await db.exec(sql('016_masked_digits_key.sql'));
  const { rows } = await db.query<{ description_key: string; merchant: string }>('SELECT description_key, merchant FROM ai_description_categories ORDER BY description_key');
  expect(rows).toEqual([
    { description_key: 'ACH GYM CO ID: ## CO: GYM CO', merchant: 'Gym Co' },
    { description_key: 'ACH PHONE CO ID: ## CO: PHONE CO', merchant: 'Phone Co Wireless' },
    { description_key: 'CARD CORNER CAFE ## KS', merchant: 'Corner Cafe (mine)' },
    { description_key: 'CARD XXL OUTFITTERS ## KS', merchant: 'XXL Outfitters' },
  ]);
  await db.close();
});
