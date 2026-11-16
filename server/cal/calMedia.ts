import { createHash } from 'node:crypto';
import { CAL_SLOTS, mediaProblem, sniffMedia } from '../../src/services/cal';
import type { CalMediaItem, CalMediaSlot } from '../../src/types';
import type { Db } from '../db/client';

/**
 * Cal's picture (Settings › AI › Chat): the owner's photo and a clip per
 * state, one row per slot in `cal_media`. Its type is what the bytes are
 * (src/services/cal.ts's sniffMedia), never what the upload claimed; the
 * page has already cropped the photo and checked each clip's length. Nothing
 * here is ever sent to a model, and nothing is fetched from anywhere.
 */
export class CalMediaRefused extends Error {
  constructor(
    readonly status: 400 | 404,
    message: string,
  ) {
    super(message);
  }
}

export type CalMedia = ReturnType<typeof createCalMedia>;

export const isCalSlot = (slot: string): slot is CalMediaSlot => (CAL_SLOTS as readonly string[]).includes(slot);

export function createCalMedia({ db }: { db: Db }) {
  return {
    /** What's there (no bytes): Settings' slots, and what the chat can show. */
    async list(): Promise<CalMediaItem[]> {
      const { rows } = await db.query<{ slot: CalMediaSlot; mime: string; size: number; sha256: string; created_at: string }>(
        `SELECT slot, mime, octet_length(bytes) AS size, sha256, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at FROM cal_media`,
      );
      return rows
        .map((row) => ({ slot: row.slot, mime: row.mime, bytes: Number(row.size), version: row.sha256.slice(0, 16), updatedAt: row.created_at }))
        .sort((a, b) => CAL_SLOTS.indexOf(a.slot) - CAL_SLOTS.indexOf(b.slot));
    },

    async get(slot: CalMediaSlot): Promise<{ mime: string; bytes: Uint8Array } | null> {
      const { rows } = await db.query<{ mime: string; bytes: Uint8Array }>('SELECT mime, bytes FROM cal_media WHERE slot = $1', [slot]);
      return rows[0] ? { mime: rows[0].mime, bytes: new Uint8Array(rows[0].bytes) } : null;
    },

    /** Puts a photo or clip in its slot, replacing what was there. */
    async put(slot: CalMediaSlot, bytes: Uint8Array): Promise<CalMediaItem[]> {
      const type = sniffMedia(bytes);
      const problem = mediaProblem(slot, type, bytes.length);
      if (problem) throw new CalMediaRefused(400, problem);
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      await db.query(
        `INSERT INTO cal_media (slot, kind, mime, bytes, sha256) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (slot) DO UPDATE SET mime = EXCLUDED.mime, bytes = EXCLUDED.bytes, sha256 = EXCLUDED.sha256, created_at = now()`,
        // A plain byte array: every Postgres driver takes one as bytea.
        [slot, slot === 'photo' ? 'photo' : 'clip', type, new Uint8Array(bytes), sha256],
      );
      return this.list();
    },

    async remove(slot: CalMediaSlot): Promise<CalMediaItem[]> {
      await db.query('DELETE FROM cal_media WHERE slot = $1', [slot]);
      return this.list();
    },

    async removeAll(): Promise<CalMediaItem[]> {
      await db.query('DELETE FROM cal_media');
      return [];
    },
  };
}
