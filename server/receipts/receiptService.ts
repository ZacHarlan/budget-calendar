import { createHash } from 'node:crypto';
import type { AiUsage, ISODate, Receipt, ReceiptsOverview } from '../../src/types';
import { modelDisplayName } from '../../src/services/aiModels';
import { addDaysISO, dayIndex, todayISO } from '../../src/services/dateUtils';
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_PICTURES, matchReceipt } from '../../src/services/receipts';
import { AiError } from '../ai/client';
import type { AiProvider } from '../ai/models';
import type { Db } from '../db/client';
import type { Repos } from '../repos';
import { createAmazonImporter } from '../import/amazonImport';
import { createProductService, linkReceiptLines, userLinksOf } from './products';
import type { FolderFile, FolderListing, ReceiptFolder } from './receiptFolder';
import { readReceipt } from './readReceipt';

/**
 * Receipts from the synced folder. A check lists the folder (free); each
 * picture not seen before is converted, read by the model once, stored with
 * what was read, and matched to its bank transaction. Model calls are bounded:
 * one per new picture (known by its content, so a copy or a rename is not read
 * again), at most MAX_READS_PER_CHECK per check — the rest wait for the next.
 * A Retry (or Read again) is the only other way to read one again.
 *
 * A reading also links each product line to a product (./products.ts), in the
 * same transaction, so repeat purchases are recognised; the user's renames,
 * merges and splits survive a re-reading.
 */

export const MAX_READS_PER_CHECK = 10;

interface ReceiptDeps {
  db: Db;
  repos: Repos;
  ai: AiProvider;
  /** The folder to watch — or how to find it, each check (Settings › Receipts can change it). */
  folder: ReceiptFolder | (() => Promise<ReceiptFolder>);
  today?: () => ISODate;
  now?: () => number;
}

const RECEIPT_COLUMNS = `r.id, r.source_file, r.source, r.status, r.error, r.merchant, r.receipt_date::text AS receipt_date, r.total_cents, r.subtotal_cents, r.tax_cents,
  r.tip_cents, r.items, r.confidence, r.match_source, r.model, to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
  t.id AS tx_id, t.account_id AS tx_account_id, t.date::text AS tx_date, t.description AS tx_description, t.amount_cents AS tx_amount_cents`;

type Row = Record<string, unknown>;
const num = (value: unknown) => (value === null || value === undefined ? undefined : Number(value));

function toReceipt(row: Row): Receipt {
  return {
    id: row.id as number,
    sourceFile: row.source_file as string,
    source: (row.source as Receipt['source']) ?? 'picture',
    status: row.status as Receipt['status'],
    ...(row.error ? { error: row.error as string } : {}),
    ...(row.merchant ? { merchant: row.merchant as string } : {}),
    ...(row.receipt_date ? { date: row.receipt_date as string } : {}),
    ...(num(row.total_cents) !== undefined && { totalCents: num(row.total_cents) }),
    ...(num(row.subtotal_cents) !== undefined && { subtotalCents: num(row.subtotal_cents) }),
    ...(num(row.tax_cents) !== undefined && { taxCents: num(row.tax_cents) }),
    ...(num(row.tip_cents) !== undefined && { tipCents: num(row.tip_cents) }),
    items: (row.items as Receipt['items']) ?? [],
    ...(num(row.confidence) !== undefined && { confidence: num(row.confidence) }),
    ...(row.tx_id
      ? {
          transaction: {
            id: row.tx_id as number,
            accountId: row.tx_account_id as number,
            date: row.tx_date as string,
            description: row.tx_description as string,
            amountCents: Number(row.tx_amount_cents),
            matchSource: (row.match_source as 'auto' | 'user') ?? 'auto',
          },
        }
      : {}),
    ...(row.model ? { modelName: modelDisplayName(row.model as string) } : {}),
    createdAt: row.created_at as string,
  };
}

export type ReceiptService = ReturnType<typeof createReceiptService>;

/** An upload that can't be taken, said plainly (400: not a picture or too many; 413: too big). */
export class ReceiptUploadRefused extends Error {
  constructor(
    readonly status: 400 | 413,
    message: string,
  ) {
    super(message);
  }
}

/** Every JPEG starts with these bytes; the page sends nothing else. */
const isJpeg = (bytes: Uint8Array) => bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;

export function createReceiptService({ db, repos, ai, folder: folderOrFind, today = todayISO, now = Date.now }: ReceiptDeps) {
  const currentFolder = () => (typeof folderOrFind === 'function' ? folderOrFind() : Promise.resolve(folderOrFind));
  const products = createProductService(db);
  let folder: ReceiptFolder | null = typeof folderOrFind === 'function' ? null : folderOrFind;
  let lastScanAt: number | null = null;
  let lastListing: FolderListing | null = null;
  let waiting = 0;
  let chain: Promise<unknown> = Promise.resolve();
  const serialized = <T>(work: () => Promise<T>): Promise<T> => {
    const run = chain.then(work);
    chain = run.catch(() => undefined);
    return run;
  };

  const oneReceipt = async (id: number): Promise<Receipt | null> => {
    const { rows } = await db.query<Row>(`SELECT ${RECEIPT_COLUMNS} FROM receipts r LEFT JOIN transactions t ON t.id = r.transaction_id WHERE r.id = $1`, [id]);
    return rows[0] ? toReceipt(rows[0]) : null;
  };

  const image = async (id: number): Promise<Buffer | null> => {
    const { rows } = await db.query<{ image: Uint8Array | null }>('SELECT image FROM receipts WHERE id = $1', [id]);
    return rows[0]?.image ? Buffer.from(rows[0].image) : null;
  };

  /** Links a read receipt to its transaction when exactly one fits (see matchReceipt). */
  async function autoMatch(id: number): Promise<void> {
    const receipt = await oneReceipt(id);
    if (!receipt || receipt.status !== 'read' || receipt.transaction || !receipt.date) return;
    const [transactions, { rows }] = await Promise.all([
      repos.listTransactionsThrough(addDaysISO(receipt.date, 10)),
      db.query<{ transaction_id: number }>('SELECT transaction_id FROM receipts WHERE transaction_id IS NOT NULL'),
    ]);
    const match = matchReceipt(receipt, transactions, new Set(rows.map((row) => row.transaction_id)));
    if (match !== null) {
      await db.query(`UPDATE receipts SET transaction_id = $2, match_source = 'auto' WHERE id = $1 AND transaction_id IS NULL`, [id, match]).catch(() => undefined);
    }
  }

  /**
   * Matches receipts to their bank charges in one go (an import of many):
   * the transactions are loaded once, and each charge is taken by one receipt
   * at most. Returns how many were matched.
   */
  async function matchAll(ids: number[]): Promise<number> {
    if (ids.length === 0) return 0;
    const { rows } = await db.query<Row>(
      `SELECT ${RECEIPT_COLUMNS} FROM receipts r LEFT JOIN transactions t ON t.id = r.transaction_id
       WHERE r.id = ANY($1::integer[]) AND r.transaction_id IS NULL AND r.status = 'read' AND r.receipt_date IS NOT NULL ORDER BY r.receipt_date, r.id`,
      [ids],
    );
    const unmatched = rows.map(toReceipt);
    if (unmatched.length === 0) return 0;
    const latest = unmatched.at(-1)!.date!;
    const [transactions, taken] = await Promise.all([
      repos.listTransactionsThrough(addDaysISO(latest, 10)),
      db.query<{ transaction_id: number }>('SELECT transaction_id FROM receipts WHERE transaction_id IS NOT NULL').then(({ rows: used }) => new Set(used.map((row) => row.transaction_id))),
    ]);
    let matched = 0;
    for (const receipt of unmatched) {
      const match = matchReceipt(receipt, transactions, taken);
      if (match === null) continue;
      taken.add(match);
      await db.query(`UPDATE receipts SET transaction_id = $2, match_source = 'auto' WHERE id = $1 AND transaction_id IS NULL`, [receipt.id, match]).catch(() => undefined);
      matched += 1;
    }
    return matched;
  }

  /** Reads one stored picture with the model and records what it said. */
  async function read(id: number, jpeg: Buffer): Promise<void> {
    const { client, prompts } = await ai.job();
    if (!client) {
      await db.query(`UPDATE receipts SET status = 'error', error = $2 WHERE id = $1`, [id, ai.notConnected]);
      return;
    }
    try {
      const { receipt, usage } = await readReceipt(client, jpeg, today(), prompts.receipt);
      // Lines the user split off are kept through a re-reading, matched by what they said.
      const carried = await userLinksOf(db, id);
      await db.transaction(async (tx) => {
        await tx.query(
          `UPDATE receipts SET status = $2, error = NULL, merchant = $3, receipt_date = $4::date, total_cents = $5, subtotal_cents = $6, tax_cents = $7, tip_cents = $8,
             items = $9::text::jsonb, confidence = $10, model = $11, usage = $12::text::jsonb, read_at = now() WHERE id = $1`,
          [
            id,
            receipt.isReceipt ? 'read' : 'not-a-receipt',
            receipt.merchant ?? null,
            receipt.date ?? null,
            receipt.totalCents ?? null,
            receipt.subtotalCents ?? null,
            receipt.taxCents ?? null,
            receipt.tipCents ?? null,
            JSON.stringify(receipt.items),
            receipt.confidence,
            client.model,
            JSON.stringify(usage satisfies AiUsage),
          ],
        );
        if (receipt.isReceipt) await linkReceiptLines(tx, id, receipt.items, receipt.merchant, carried);
        else await tx.query('DELETE FROM receipt_line_products WHERE receipt_id = $1', [id]);
      });
      if (receipt.isReceipt) await autoMatch(id);
    } catch (error) {
      // AiError messages are written for the user; anything else is not trusted to be safe to show.
      const message = error instanceof AiError ? error.message : 'The receipt could not be read. Try Retry.';
      await db.query(`UPDATE receipts SET status = 'error', error = $2 WHERE id = $1`, [id, message]);
    }
  }

  /** Reads stored pictures one after another, never left looking "reading…" for ever. */
  async function readStored(id: number, jpeg: Buffer): Promise<void> {
    try {
      await read(id, jpeg);
    } catch {
      await db.query(`UPDATE receipts SET status = 'error', error = 'The receipt could not be read. Try Retry.' WHERE id = $1 AND status = 'reading'`, [id]).catch(() => undefined);
    }
  }

  /** A file seen for the first time: stored, converted and read. */
  async function take(file: FolderFile, from: ReceiptFolder): Promise<void> {
    const bytes = await from.readBytes(file);
    const hash = createHash('sha256').update(bytes).digest('hex');
    // A copy of a receipt already known (another name, or saved again) is not read twice.
    const known = await db.query<{ id: number }>(
      `UPDATE receipts SET source_file = $2, source_size = $3, source_mtime_ms = $4 WHERE content_hash = $1 RETURNING id`,
      [hash, file.name, file.size, file.mtimeMs],
    );
    if (known.rows[0]) return;
    const { rows } = await db.query<{ id: number }>(
      `INSERT INTO receipts (source_file, source_size, source_mtime_ms, content_hash, status) VALUES ($1, $2, $3, $4, 'reading')
       ON CONFLICT (content_hash) DO NOTHING RETURNING id`,
      [file.name, file.size, file.mtimeMs, hash],
    );
    const id = rows[0]?.id;
    if (id === undefined) return;
    let jpeg: Buffer;
    try {
      jpeg = await from.toJpeg(file);
    } catch {
      await db.query(`UPDATE receipts SET status = 'error', error = $2 WHERE id = $1`, [id, "This file couldn't be opened as a picture."]);
      return;
    }
    try {
      // A plain byte array: every Postgres driver takes one as bytea.
      await db.query('UPDATE receipts SET image = $2 WHERE id = $1', [id, new Uint8Array(jpeg)]);
      await read(id, jpeg);
    } catch {
      // Never left looking "reading…" for ever: it can be retried.
      await db.query(`UPDATE receipts SET status = 'error', error = 'The receipt could not be read. Try Retry.' WHERE id = $1 AND status = 'reading'`, [id]).catch(() => undefined);
    }
  }

  async function check(): Promise<void> {
    const from = await currentFolder();
    folder = from;
    const listing = await from.list();
    lastListing = listing;
    lastScanAt = now();
    if (!listing.readable) return;
    for (const path of listing.downloading) await from.download(path);
    const { rows } = await db.query<{ source_file: string; source_size: string; source_mtime_ms: string }>(
      'SELECT source_file, source_size::text, source_mtime_ms::text FROM receipts',
    );
    const seen = new Set(rows.map((row) => `${row.source_file}|${row.source_size}|${row.source_mtime_ms}`));
    const fresh = listing.files.filter((file) => !seen.has(`${file.name}|${file.size}|${file.mtimeMs}`));
    for (const file of fresh.slice(0, MAX_READS_PER_CHECK)) await take(file, from).catch(() => undefined);
    waiting = Math.max(0, fresh.length - MAX_READS_PER_CHECK) + listing.downloading.length;
  }

  return {
    /** Looks in the folder now and reads what is new. */
    scan(): Promise<void> {
      return serialized(check);
    },

    /**
     * Pictures added on the Receipts page (any computer): JPEGs the page made
     * from whatever was dropped. Stored at once and read in the background,
     * one after another, at most MAX_UPLOAD_PICTURES per upload — one AI read
     * each. `hash` is the original file's SHA-256 (so the same picture also
     * saved in the folder is recognised); else the JPEG's. A picture already
     * known is never read, or paid for, twice.
     */
    async upload(pictures: { name: string; bytes: Uint8Array; hash?: string }[]): Promise<{ added: number; known: number }> {
      if (pictures.length === 0) throw new ReceiptUploadRefused(400, 'No pictures came with that.');
      if (pictures.length > MAX_UPLOAD_PICTURES) throw new ReceiptUploadRefused(400, `At most ${MAX_UPLOAD_PICTURES} pictures at a time.`);
      for (const picture of pictures) {
        if (picture.bytes.length > MAX_UPLOAD_BYTES) throw new ReceiptUploadRefused(413, `${picture.name} is too big for a receipt picture.`);
        if (!isJpeg(picture.bytes)) throw new ReceiptUploadRefused(400, `${picture.name} isn't a picture the app can read.`);
      }
      const added: { id: number; jpeg: Buffer }[] = [];
      let known = 0;
      for (const picture of pictures) {
        const hash = picture.hash ?? createHash('sha256').update(picture.bytes).digest('hex');
        const { rows } = await db.query<{ id: number }>(
          `INSERT INTO receipts (source_file, source_size, source_mtime_ms, content_hash, status, image) VALUES ($1, $2, $3, $4, 'reading', $5)
           ON CONFLICT (content_hash) DO NOTHING RETURNING id`,
          [picture.name.slice(0, 255), picture.bytes.length, now(), hash, new Uint8Array(picture.bytes)],
        );
        if (rows[0]) added.push({ id: rows[0].id, jpeg: Buffer.from(picture.bytes) });
        else known += 1;
      }
      // Read in the background, in turn with folder checks: the page looks back until they're done.
      void serialized(async () => {
        for (const { id, jpeg } of added) await readStored(id, jpeg);
      });
      return { added: added.length, known };
    },

    async overview(): Promise<ReceiptsOverview> {
      const { rows } = await db.query<Row>(
        `SELECT ${RECEIPT_COLUMNS} FROM receipts r LEFT JOIN transactions t ON t.id = r.transaction_id
         WHERE NOT r.hidden ORDER BY r.receipt_date DESC NULLS FIRST, r.id DESC LIMIT 500`,
      );
      const shown = folder ?? (await currentFolder());
      const receipts = rows.map(toReceipt);
      // Each line shows the product it's linked to (the link is kept apart from what was read).
      const byId = new Map(receipts.map((receipt) => [receipt.id, receipt]));
      const links = await db.query<{ receipt_id: number; line_no: number; product_id: number }>(
        'SELECT receipt_id, line_no, product_id FROM receipt_line_products WHERE receipt_id = ANY($1::integer[])',
        [[...byId.keys()]],
      );
      for (const link of links.rows) {
        const item = byId.get(link.receipt_id)?.items[link.line_no];
        if (item) item.productId = link.product_id;
      }
      return {
        status: {
          folder: shown.label,
          folderAvailable: Boolean(shown.path),
          ...(shown.path && { folderPath: shown.path }),
          readable: lastListing === null ? true : lastListing.readable,
          ...(lastListing && !lastListing.readable && { problem: lastListing.problem }),
          ...(lastScanAt !== null && { lastScanAt: new Date(lastScanAt).toISOString() }),
          waiting,
          aiConfigured: ai.configured(),
        },
        receipts,
        products: await products.list(),
      };
    },

    /** Renaming, merging and splitting products (Receipts › an item › Edit). Never calls the model. */
    products,

    /** Amazon's order history, imported as receipts (Receipts › Import Amazon orders). Never calls the model. */
    amazon: createAmazonImporter({ db, matchAll }),

    /** The picture that was read (a JPEG). */
    image,

    /** Reads a receipt again (after an error, a poor reading, or to find its products) — a model call the user asked for. */
    retry(id: number): Promise<Receipt | null> {
      return serialized(async () => {
        const jpeg = await image(id);
        if (!jpeg) throw new AiError('not-found', 'That receipt has no picture to read.');
        await db.query(`UPDATE receipts SET status = 'reading', error = NULL, transaction_id = CASE WHEN match_source = 'user' THEN transaction_id END WHERE id = $1`, [id]);
        await read(id, jpeg);
        return oneReceipt(id);
      });
    },

    /** The user says which transaction it is (or that it is none). */
    async link(id: number, transactionId: number | null): Promise<Receipt | null> {
      await db.query(`UPDATE receipts SET transaction_id = $2, match_source = CASE WHEN $2::integer IS NULL THEN NULL ELSE 'user' END WHERE id = $1`, [id, transactionId]);
      return oneReceipt(id);
    },

    /** Transactions it could be, for linking by hand: spending near its date, closest in size first. */
    async candidates(id: number) {
      const receipt = await oneReceipt(id);
      if (!receipt?.date) return [];
      const day = dayIndex(receipt.date);
      const transactions = await repos.listTransactionsThrough(addDaysISO(receipt.date, 14));
      return transactions
        .filter((tx) => tx.amountCents < 0 && Math.abs(dayIndex(tx.date) - day) <= 14)
        .sort((a, b) => Math.abs(-a.amountCents - (receipt.totalCents ?? 0)) - Math.abs(-b.amountCents - (receipt.totalCents ?? 0)))
        .slice(0, 20)
        .map((tx) => ({ id: tx.id!, accountId: tx.accountId, date: tx.date, description: tx.description, merchant: tx.merchant, amountCents: tx.amountCents }));
    },

    /** Off the list for good (the picture stays in the folder, and is not read again). */
    async hide(id: number): Promise<void> {
      await db.query('UPDATE receipts SET hidden = true, transaction_id = NULL WHERE id = $1', [id]);
    },

    /** Readings cut off by a restart are marked, so they can be retried. */
    async failInterrupted(): Promise<void> {
      await db.query(`UPDATE receipts SET status = 'error', error = 'The app stopped while reading this. Try Retry.' WHERE status = 'reading'`);
    },

    whenIdle(): Promise<void> {
      return chain.then(() => undefined);
    },
  };
}
