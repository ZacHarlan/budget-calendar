import type { Product, ProductChanges, ReceiptItem } from '../../src/types';
import { productKeys } from '../../src/services/products';
import type { Db, Queryable } from '../db/client';

/**
 * Products from receipts (Shop Local): each receipt line that is a product is
 * linked to one, so the same thing bought again — on another receipt, read a
 * little differently — is one product with several purchases.
 *
 * Linking happens when a receipt is read (in the same transaction as the
 * reading). Keys find a product again (src/services/products.ts productKeys);
 * two different barcodes are never one product. What the user decides wins
 * for good: a product they renamed or merged is never changed by a reading,
 * and a line they split off stays split through a re-reading (carried by what
 * the line said). Nothing here calls the model.
 */

/** A product a person can't act on (404) or a change that can't be made (400). */
export class ProductRefused extends Error {
  constructor(
    readonly status: 400 | 404,
    message: string,
  ) {
    super(message);
  }
}

/** The user's links of a receipt's lines, by what each line said — carried through a re-reading. */
export type CarriedLinks = Map<string, number[]>;

const lineIdentity = (item: Pick<ReceiptItem, 'description' | 'amountCents'>) => `${item.description}|${item.amountCents}`;

export async function userLinksOf(q: Queryable, receiptId: number): Promise<CarriedLinks> {
  const { rows } = await q.query<{ items: ReceiptItem[]; line_no: number; product_id: number }>(
    `SELECT r.items, l.line_no, l.product_id FROM receipt_line_products l JOIN receipts r ON r.id = l.receipt_id
     WHERE l.receipt_id = $1 AND l.linked_by = 'user' ORDER BY l.line_no`,
    [receiptId],
  );
  const carried: CarriedLinks = new Map();
  for (const row of rows) {
    const item = row.items[row.line_no];
    if (!item) continue;
    carried.set(lineIdentity(item), [...(carried.get(lineIdentity(item)) ?? []), row.product_id]);
  }
  return carried;
}

/**
 * Links a receipt's lines to products after a reading: the user's own links
 * first (by what the line said), then each product line to the product its
 * keys find — or a new product, made from what the line said.
 */
export async function linkReceiptLines(q: Queryable, receiptId: number, items: ReceiptItem[], merchant: string | undefined, carried: CarriedLinks): Promise<void> {
  await q.query('DELETE FROM receipt_line_products WHERE receipt_id = $1', [receiptId]);
  for (const [lineNo, item] of items.entries()) {
    const kept = carried.get(lineIdentity(item))?.shift();
    if (kept !== undefined) {
      await q.query(`INSERT INTO receipt_line_products (receipt_id, line_no, product_id, linked_by) SELECT $1, $2, id, 'user' FROM products WHERE id = $3`, [
        receiptId,
        lineNo,
        kept,
      ]);
      continue;
    }
    const facts = item.product;
    if (!facts) continue;

    const keys = productKeys(facts, merchant);
    let product: { id: number; gtin: string | null } | undefined;
    for (const key of keys) {
      const { rows } = await q.query<{ id: number; gtin: string | null }>('SELECT p.id, p.gtin FROM product_keys k JOIN products p ON p.id = k.product_id WHERE k.key = $1', [key]);
      const found = rows[0];
      // Two different barcodes are two different products, whatever the names say.
      if (found && !(facts.gtin && found.gtin && found.gtin !== facts.gtin)) {
        product = found;
        break;
      }
    }
    if (!product) {
      const { rows } = await q.query<{ id: number }>(
        `INSERT INTO products (name, brand, variant, size_value, size_unit, pack_count, gtin, category) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [facts.name, facts.brand ?? null, facts.variant ?? null, facts.sizeValue ?? null, facts.sizeUnit ?? null, facts.packCount ?? null, facts.gtin ?? null, item.category],
      );
      product = { id: rows[0]!.id, gtin: facts.gtin ?? null };
    } else if (facts.gtin && !product.gtin) {
      // A barcode read later is a fact about the product — it doesn't change what anyone called it.
      await q.query('UPDATE products SET gtin = $2 WHERE id = $1 AND gtin IS NULL', [product.id, facts.gtin]);
    }
    for (const key of keys) await q.query('INSERT INTO product_keys (key, product_id) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', [key, product.id]);
    await q.query(`INSERT INTO receipt_line_products (receipt_id, line_no, product_id, linked_by) VALUES ($1, $2, $3, 'auto')`, [receiptId, lineNo, product.id]);
  }
}

const PRODUCT_COLUMNS = `p.id, p.name, p.brand, p.variant, p.size_value::text AS size_value, p.size_unit, p.pack_count, p.gtin, p.category, p.edited_by_user`;

function toProduct(row: Record<string, unknown>): Product {
  return {
    id: row.id as number,
    name: row.name as string,
    ...(row.brand ? { brand: row.brand as string } : {}),
    ...(row.variant ? { variant: row.variant as string } : {}),
    ...(row.size_value !== null && row.size_value !== undefined ? { sizeValue: Number(row.size_value) } : {}),
    ...(row.size_unit ? { sizeUnit: row.size_unit as Product['sizeUnit'] } : {}),
    ...(row.pack_count ? { packCount: Number(row.pack_count) } : {}),
    ...(row.gtin ? { gtin: row.gtin as string } : {}),
    ...(row.category ? { category: row.category as string } : {}),
    editedByUser: row.edited_by_user as boolean,
    purchaseCount: Number(row.purchases ?? 0),
    ...(row.last_bought ? { lastBought: row.last_bought as string } : {}),
  };
}

/** One product as it stands (the user's name and details when they set them). */
export async function productById(q: Queryable, id: number): Promise<Product | null> {
  const { rows } = await q.query(`SELECT ${PRODUCT_COLUMNS} FROM products p WHERE p.id = $1`, [id]);
  return rows[0] ? toProduct(rows[0]) : null;
}

export type ProductService = ReturnType<typeof createProductService>;

export function createProductService(db: Db) {
  const exists = async (q: Queryable, id: number) => (await q.query('SELECT 1 FROM products WHERE id = $1', [id])).rows.length > 0;

  return {
    /** Products bought on receipts still on the list, most often bought first. */
    async list(): Promise<Product[]> {
      const { rows } = await db.query(
        `SELECT ${PRODUCT_COLUMNS}, count(*) AS purchases, max(r.receipt_date)::text AS last_bought
         FROM products p JOIN receipt_line_products l ON l.product_id = p.id JOIN receipts r ON r.id = l.receipt_id AND NOT r.hidden
         GROUP BY p.id ORDER BY count(*) DESC, max(r.receipt_date) DESC NULLS LAST, p.id LIMIT 5000`,
      );
      return rows.map(toProduct);
    },

    /** The user's name and details for a product: kept for good, whatever later receipts say. */
    async update(id: number, changes: ProductChanges): Promise<void> {
      const { rows } = await db.query(
        `UPDATE products SET name = $2, brand = $3, variant = $4, size_value = $5, size_unit = $6, pack_count = $7, edited_by_user = true WHERE id = $1 RETURNING id`,
        [id, changes.name, changes.brand ?? null, changes.variant ?? null, changes.sizeValue ?? null, changes.sizeValue ? (changes.sizeUnit ?? null) : null, changes.packCount ?? null],
      );
      if (rows.length === 0) throw new ProductRefused(404, 'That product is no longer there.');
    },

    /** "Same product as…": every purchase of `id` (and how it's found again) becomes `into`'s. */
    merge(id: number, into: number): Promise<void> {
      if (id === into) return Promise.reject(new ProductRefused(400, 'That is the same product.'));
      return db.transaction(async (tx) => {
        if (!(await exists(tx, id)) || !(await exists(tx, into))) throw new ProductRefused(404, 'That product is no longer there.');
        await tx.query('UPDATE product_keys SET product_id = $2 WHERE product_id = $1', [id, into]);
        await tx.query('UPDATE receipt_line_products SET product_id = $2 WHERE product_id = $1', [id, into]);
        await tx.query('UPDATE products SET edited_by_user = true, gtin = COALESCE(gtin, (SELECT gtin FROM products WHERE id = $1)) WHERE id = $2', [id, into]);
        await tx.query('DELETE FROM products WHERE id = $1', [id]);
      });
    },

    /** "Not this product": a receipt line becomes a product of its own (named as the line said), kept through re-readings. */
    split(receiptId: number, lineNo: number): Promise<number> {
      return db.transaction(async (tx) => {
        const { rows } = await tx.query<{ items: ReceiptItem[] }>(
          `SELECT r.items FROM receipts r JOIN receipt_line_products l ON l.receipt_id = r.id AND l.line_no = $2 WHERE r.id = $1`,
          [receiptId, lineNo],
        );
        const item = rows[0]?.items[lineNo];
        if (!item) throw new ProductRefused(404, 'That line isn’t linked to a product.');
        const facts = item.product;
        const created = await tx.query<{ id: number }>(
          `INSERT INTO products (name, brand, variant, size_value, size_unit, pack_count, category, edited_by_user) VALUES ($1, $2, $3, $4, $5, $6, $7, true) RETURNING id`,
          [facts?.name ?? item.description, facts?.brand ?? null, facts?.variant ?? null, facts?.sizeValue ?? null, facts?.sizeUnit ?? null, facts?.packCount ?? null, item.category],
        );
        const productId = created.rows[0]!.id;
        await tx.query(`UPDATE receipt_line_products SET product_id = $3, linked_by = 'user' WHERE receipt_id = $1 AND line_no = $2`, [receiptId, lineNo, productId]);
        return productId;
      });
    },
  };
}
