import type { AmazonImportPreview, AmazonImportResult, AmazonShipment, ReceiptImport, ReceiptItem } from '../../src/types';
import { sizeFromName } from '../../src/services/products';
import type { Db, Queryable } from '../db/client';
import { linkReceiptLines } from '../receipts/products';

/**
 * Amazon's order history (Shop Local): what the page read from Amazon's file
 * — only order ids, dates, item names, ASINs, prices and quantities ever
 * reach the server — stored as receipts with no picture, one per shipment
 * (Amazon charges the card when each shipment goes out). Each item is a
 * product (found again by its ASIN), so repeat Amazon purchases are recognised
 * like any other. A shipment is matched to its card charge only by the exact
 * total within the receipt matcher's window; split charges aren't guessed.
 *
 * Re-importing the same file adds nothing (a shipment's key is its order id
 * and date; a whole order's — from a JSON export, which has no shipments —
 * its order id), and an order already here from one kind of file is not
 * added again from the other. Each import is a batch that can be undone.
 * Nothing here calls the model or leaves the machine.
 */

const AMAZON = 'Amazon';
/** Amazon's order history has no categories: everything bought there is shopping. */
const CATEGORY = 'Shopping';

const keyOf = (shipment: AmazonShipment) => (shipment.wholeOrder ? `amazon:${shipment.orderId}` : `amazon:${shipment.orderId}:${shipment.shipDate ?? shipment.orderDate}`);
/** A shipment's date is when it shipped (when the card is charged), else when it was ordered. */
const dateOf = (shipment: AmazonShipment) => shipment.shipDate ?? shipment.orderDate;

/** A shipment as receipt lines: each item (a product), its discount, the order's own discount, then shipping; tax is what's left of the charge. */
export function receiptOf(shipment: AmazonShipment): { items: ReceiptItem[]; subtotalCents: number; taxCents?: number } {
  const items: ReceiptItem[] = [];
  let subtotalCents = 0;
  let shippingCents = 0;
  let discountCents = 0;
  for (const item of shipment.items) {
    const name = item.name.slice(0, 160);
    const lineCents = item.unitPriceCents * item.quantity;
    subtotalCents += lineCents;
    shippingCents += item.shippingCents;
    discountCents += item.discountCents;
    items.push({
      description: name,
      ...(item.quantity > 1 && { quantity: item.quantity }),
      amountCents: lineCents,
      category: CATEGORY,
      // Amazon's own name for it — not a reading, so no doubt about what it is.
      product: { name, ...(item.asin && { asin: item.asin }), ...sizeFromName(item.name), ...(item.quantity > 1 && { unitPriceCents: item.unitPriceCents }), confidence: 1 },
    });
    if (item.discountCents > 0) items.push({ description: 'Discount', amountCents: -item.discountCents, category: CATEGORY, appliesToPrevious: true });
  }
  // Not tied to an item (the file didn't say which it was for), so no product's price is lowered by it.
  if (shipment.discountCents) {
    discountCents += shipment.discountCents;
    items.push({ description: 'Discount', amountCents: -shipment.discountCents, category: CATEGORY });
  }
  if (shippingCents > 0) items.push({ description: 'Shipping', amountCents: shippingCents, category: CATEGORY });
  const taxCents = shipment.totalCents === undefined ? undefined : shipment.totalCents - (subtotalCents + shippingCents - discountCents);
  return { items, subtotalCents, ...(taxCents !== undefined && taxCents >= 0 && { taxCents }) };
}

export type AmazonImporter = ReturnType<typeof createAmazonImporter>;

export function createAmazonImporter({ db, matchAll }: { db: Db; matchAll: (receiptIds: number[]) => Promise<number> }) {
  /**
   * Which shipments are already here: the same key, or the same order from the
   * other kind of file — a whole order stands for all of its shipments, and
   * any shipment of an order means that order is here.
   */
  const alreadyHere = async (shipments: AmazonShipment[], q: Queryable = db): Promise<(shipment: AmazonShipment) => boolean> => {
    const { rows } = await q.query<{ content_hash: string }>(
      `SELECT content_hash FROM receipts WHERE source = 'amazon' AND split_part(content_hash, ':', 2) = ANY($1::text[])`,
      [[...new Set(shipments.map((shipment) => shipment.orderId))]],
    );
    const keys = new Set(rows.map((row) => row.content_hash));
    const orderOf = (key: string) => key.split(':')[1]!;
    const whole = new Set(rows.filter((row) => row.content_hash.split(':').length === 2).map((row) => orderOf(row.content_hash)));
    const shipped = new Set(rows.filter((row) => row.content_hash.split(':').length === 3).map((row) => orderOf(row.content_hash)));
    return (shipment) => keys.has(keyOf(shipment)) || whole.has(shipment.orderId) || (shipment.wholeOrder === true && shipped.has(shipment.orderId));
  };

  return {
    /** What importing would add — nothing written. */
    async preview(shipments: AmazonShipment[]): Promise<AmazonImportPreview> {
      const here = await alreadyHere(shipments);
      const dates = shipments.map(dateOf).sort();
      return {
        shipments: shipments.length,
        items: shipments.reduce((sum, shipment) => sum + shipment.items.length, 0),
        newShipments: shipments.filter((shipment) => !here(shipment)).length,
        ...(dates.length > 0 && { from: dates[0], to: dates.at(-1) }),
      };
    },

    /** Stores the shipments not imported before (as one undoable import), links their products, then matches them to card charges. */
    async commit(shipments: AmazonShipment[], fileName?: string): Promise<AmazonImportResult> {
      const { added, items } = await db.transaction(async (tx) => {
        const batch = (await tx.query<{ id: number }>(`INSERT INTO receipt_imports (kind, file_name) VALUES ('amazon', $1) RETURNING id`, [fileName?.slice(0, 255) ?? null])).rows[0]!.id;
        const ids: number[] = [];
        let itemCount = 0;
        const here = await alreadyHere(shipments, tx);
        for (const shipment of shipments) {
          if (here(shipment)) continue;
          const { items: lines, subtotalCents, taxCents } = receiptOf(shipment);
          const { rows } = await tx.query<{ id: number }>(
            `INSERT INTO receipts (source_file, source_size, source_mtime_ms, content_hash, status, merchant, receipt_date, total_cents, subtotal_cents, tax_cents,
                                   items, confidence, source, import_id, read_at)
             VALUES ($1, 0, 0, $2, 'read', $3, $4::date, $5, $6, $7, $8::text::jsonb, 1, 'amazon', $9, now())
             ON CONFLICT (content_hash) DO NOTHING RETURNING id`,
            [`Amazon order ${shipment.orderId}`, keyOf(shipment), AMAZON, dateOf(shipment), shipment.totalCents ?? null, subtotalCents, taxCents ?? null, JSON.stringify(lines), batch],
          );
          const id = rows[0]?.id;
          if (id === undefined) continue;
          await linkReceiptLines(tx, id, lines, AMAZON, new Map());
          ids.push(id);
          itemCount += shipment.items.length;
        }
        // Nothing new: no empty import left in the list.
        if (ids.length === 0) await tx.query('DELETE FROM receipt_imports WHERE id = $1', [batch]);
        return { added: ids, items: itemCount };
      });
      return { added: added.length, alreadyThere: shipments.length - added.length, items, matched: await matchAll(added) };
    },

    /** Imports so far, newest first. */
    async imports(): Promise<ReceiptImport[]> {
      const { rows } = await db.query<{ id: number; file_name: string | null; created_at: string; receipts: string; first: string | null; last: string | null }>(
        `SELECT i.id, i.file_name, to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at, count(r.id) AS receipts,
                min(r.receipt_date)::text AS first, max(r.receipt_date)::text AS last
         FROM receipt_imports i LEFT JOIN receipts r ON r.import_id = i.id GROUP BY i.id ORDER BY i.id DESC`,
      );
      return rows.map((row) => ({
        id: row.id,
        ...(row.file_name && { fileName: row.file_name }),
        createdAt: row.created_at,
        receipts: Number(row.receipts),
        ...(row.first && { from: row.first }),
        ...(row.last && { to: row.last }),
      }));
    },

    /** Undoes imports: their receipts (and product links) go with them. */
    async remove(ids: number[]): Promise<{ removed: number }> {
      const { rows } = await db.query<{ n: string }>(
        `WITH gone AS (DELETE FROM receipt_imports WHERE id = ANY($1::integer[]) RETURNING id) SELECT count(*) AS n FROM gone`,
        [ids],
      );
      return { removed: Number(rows[0]?.n ?? 0) };
    },
  };
}
