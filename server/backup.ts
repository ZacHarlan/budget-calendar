import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BackupStatus } from '../src/types';
import type { Db } from './db/client';
import { appliedMigrations, knownMigrations, migrate } from './db/migrate';
import { isDumpable, openDumpInMemory } from './db/pglite';

/**
 * Backups of the built-in database (Settings › Your data):
 *
 *  - **Back up now** downloads the whole database as one file (PGlite's
 *    compressed data directory). It's only the database: nothing from .env —
 *    no keys, passwords or bank connection — is ever in a backup.
 *  - **Automatic**: a daily one (the last 7 are kept), and one before an
 *    update runs new migrations, both in the backups folder beside .env.
 *  - **Restore** replaces everything with a backup: checked first (a Budget
 *    Calendar backup? from this version or an older one?), the current data
 *    saved as a backup, then swapped in behind the same database handle and
 *    brought up to date with any migrations it lacks. A backup from a NEWER
 *    version is refused: this app doesn't know its tables.
 *
 * With a Postgres server (DATABASE_URL, Docker) none of this applies: the
 * server's own tools (pg_dump) back it up.
 */

export class BackupRefused extends Error {
  constructor(
    readonly status: 400 | 409,
    message: string,
  ) {
    super(message);
  }
}

type Kind = 'daily' | 'before-update' | 'before-restore';
/** How many of each kind of automatic backup are kept. */
export const KEEP = 7;
const DAY_MS = 24 * 3_600_000;
/** With no daily backup for this long (and the app trying), the app says so on screen. */
export const STALE_AFTER_DAYS = 3;
const FILE = /^(daily|before-update|before-restore)-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})\.tar\.gz$/;

const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace(/:/g, '-');

export type Backups = ReturnType<typeof createBackups>;

export function createBackups({ db, backupsDir, now = Date.now }: { db: Db; backupsDir: string; now?: () => number }) {
  const supported = isDumpable(db);
  /**
   * The scheduler has asked for the daily backup since the app started. Until
   * it has, an old last backup means only that the app wasn't open — the first
   * check after opening makes one — so nothing is said about it.
   */
  let dailyTried = false;

  function list(): { name: string; kind: Kind; at: number; bytes: number }[] {
    let names: string[];
    try {
      names = readdirSync(backupsDir);
    } catch {
      return [];
    }
    return names
      .flatMap((name) => {
        const match = FILE.exec(name);
        if (!match) return [];
        const at = Date.parse(`${match[2]}T${match[3]}:${match[4]}:${match[5]}Z`);
        return [{ name, kind: match[1] as Kind, at, bytes: statSync(join(backupsDir, name)).size }];
      })
      .sort((a, b) => b.at - a.at);
  }

  /** Writes an automatic backup of `kind` and keeps only the newest KEEP of that kind. */
  async function write(kind: Kind): Promise<string | null> {
    if (!isDumpable(db)) return null;
    const bytes = await db.dump();
    mkdirSync(backupsDir, { recursive: true });
    const name = `${kind}-${stamp(now())}.tar.gz`;
    writeFileSync(join(backupsDir, name), bytes);
    for (const old of list().filter((backup) => backup.kind === kind).slice(KEEP)) rmSync(join(backupsDir, old.name), { force: true });
    return name;
  }

  return {
    status(): BackupStatus {
      if (!supported) {
        return { supported: false, reason: 'Your data is in a Postgres server, so back it up with that server’s own tools (pg_dump).' };
      }
      return {
        supported: true,
        backupsDir,
        automatic: list().map(({ name, kind, at, bytes }) => ({ name, kind, createdAt: new Date(at).toISOString(), bytes })),
      };
    },

    /** The whole database, now, as one file to download. */
    async download(): Promise<{ bytes: Uint8Array; fileName: string }> {
      if (!isDumpable(db)) throw new BackupRefused(409, 'Your data is in a Postgres server, so back it up with that server’s own tools (pg_dump).');
      return { bytes: await db.dump(), fileName: `budget-calendar-backup-${stamp(now()).slice(0, 10)}.tar.gz` };
    },

    /** Once a day: the daily backup, unless one was made in the last 24 hours. */
    async ensureDaily(): Promise<string | null> {
      try {
        const latest = list().find((backup) => backup.kind === 'daily');
        if (latest && now() - latest.at < DAY_MS) return null;
        return await write('daily');
      } finally {
        dailyTried = true;
      }
    },

    /**
     * What to tell the person (no I/O beyond listing the folder): 'unsupported'
     * on a Postgres server (its own tools back it up), 'stale' when the app has
     * tried since it started and still has no daily backup from the last
     * STALE_AFTER_DAYS days, else null.
     */
    attention(): 'unsupported' | 'stale' | null {
      if (!supported) return 'unsupported';
      if (!dailyTried) return null;
      const latest = list().find((backup) => backup.kind === 'daily');
      return latest && now() - latest.at < STALE_AFTER_DAYS * DAY_MS ? null : 'stale';
    },

    /** Before an update's new migrations change the tables: a backup of the data as it was (not for a new, empty database). */
    async beforeMigrations(): Promise<string | null> {
      const applied = await appliedMigrations(db);
      if (applied.length === 0) return null;
      const pending = knownMigrations().filter((name) => !applied.includes(name));
      return pending.length > 0 ? write('before-update') : null;
    },

    /** Replaces everything with `bytes` (a backup file), after checking it and saving what's there now. */
    async restore(bytes: Uint8Array): Promise<{ applied: string[] }> {
      if (!isDumpable(db)) throw new BackupRefused(409, 'Your data is in a Postgres server: restore it with that server’s own tools.');
      let inside: string[];
      try {
        const probe = await openDumpInMemory(bytes);
        try {
          inside = await appliedMigrations(probe);
        } finally {
          await probe.close();
        }
      } catch {
        throw new BackupRefused(400, 'That file isn’t a Budget Calendar backup (or it’s damaged).');
      }
      if (!inside.includes('001_init.sql')) throw new BackupRefused(400, 'That file isn’t a Budget Calendar backup.');
      const known = knownMigrations();
      const newer = inside.filter((name) => !known.includes(name));
      if (newer.length > 0) throw new BackupRefused(409, 'That backup comes from a newer version of Budget Calendar. Update the app, then restore it.');

      await write('before-restore');
      await db.replaceWith(bytes);
      // An older backup is brought up to date.
      return { applied: await migrate(db) };
    },
  };
}
