import type { Queryable } from '../db/client';
import { descriptionKeySql } from './descriptionKey';

/**
 * Categories the user chose for one amount of one kind of transaction
 * (category_amount_rules; set by a correction "only for this amount"). They
 * are written onto the transactions themselves, as their own category, which
 * already outranks the AI's everywhere — so no view needs to know about them.
 *
 * Every path that adds transactions calls this with the new rows' ids (bank
 * sync, bulk and legacy inserts, typed-in entries, bank-file import), inside
 * the same database transaction. Only rows with no category of their own are
 * filled; a category the user typed is never overwritten.
 */
export async function applyAmountRules(db: Queryable, ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  await db.query(
    `UPDATE transactions t SET category = r.category
       FROM category_amount_rules r
      WHERE t.id = ANY($1::integer[])
        AND (t.category IS NULL OR btrim(t.category) = '')
        AND r.amount_cents = t.amount_cents
        AND r.description_key = ${descriptionKeySql('t.description')}`,
    [ids],
  );
}
