import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { Db } from './client';
import { lockDataFolder } from './lock';

/**
 * Postgres compiled to WebAssembly, in this process: the app's built-in
 * database (files in a data folder — no Docker, no server to install), and,
 * in memory, the demo dataset and the tests' database. Same SQL, same
 * migrations as real Postgres.
 *
 * PGlite has ONE connection. A transaction holds it until it ends, so a query
 * on the outer handle from inside a transaction would wait for itself
 * forever. That mistake throws here instead of hanging: inside a transaction,
 * use the transaction's own handle.
 *
 * A database in a folder can also be copied whole (`dump`, a backup) and
 * replaced whole (`replaceWith`, a restore) while the app runs: the handle
 * everything holds stays the same; new queries wait while the files change.
 */

/** A built-in database: what backups need beyond a `Db`. */
export interface DumpableDb extends Db {
  /** The whole database as one compressed file (PGlite's data-directory tarball). Queries pause meanwhile. */
  dump(): Promise<Uint8Array>;
  /** Replaces the whole database with a dump. On failure the one before stays. Queries wait meanwhile. */
  replaceWith(dump: Uint8Array): Promise<void>;
}

/** …kept in a folder (the app's). */
export interface FolderDb extends DumpableDb {
  readonly dataDir: string;
}

/** Can this database be backed up here (the built-in one), or is it a Postgres server's job (pg_dump)? */
export const isDumpable = (db: Db): db is DumpableDb => typeof (db as Partial<DumpableDb>).dump === 'function';

/** Where in the data folder the database's own files are (Postgres owns that directory; nothing else goes in it). */
export const DATABASE_DIR = 'database';

interface Engine {
  current: PGlite;
}

function wrap(engine: Engine, close: () => Promise<void>): Db & { exclusive: <T>(work: () => Promise<T>) => Promise<T> } {
  // Per database: a transaction on one never stops queries on another (moving data reads one while writing the other).
  const inTransaction = new AsyncLocalStorage<true>();
  // While the files are being copied or replaced, everything else waits its turn.
  let gate: Promise<void> = Promise.resolve();
  let active = 0;
  let idle: (() => void) | null = null;

  const outer = async <T>(run: () => Promise<T>): Promise<T> => {
    if (inTransaction.getStore()) {
      throw new Error('A query on the database was made inside a transaction — use the transaction’s own handle (PGlite would wait forever).');
    }
    await gate;
    active += 1;
    try {
      return await run();
    } finally {
      active -= 1;
      if (active === 0) idle?.();
    }
  };

  /** Runs `work` with nothing else on the database: new queries wait, running ones finish first. */
  const exclusive = async <T>(work: () => Promise<T>): Promise<T> => {
    const previous = gate;
    let open!: () => void;
    gate = previous.then(() => new Promise<void>((resolve) => (open = resolve)));
    await previous;
    if (active > 0) await new Promise<void>((resolve) => (idle = resolve));
    idle = null;
    try {
      return await work();
    } finally {
      open();
    }
  };

  return {
    kind: 'pglite',
    query: (sql, params) => outer(async () => ({ rows: (await engine.current.query(sql, params)).rows as never[] })),
    exec: (sql) =>
      outer(async () => {
        await engine.current.exec(sql);
      }),
    transaction: (work) =>
      outer(
        () =>
          engine.current.transaction((tx) =>
            inTransaction.run(true, () => work({ query: async (sql, params) => ({ rows: (await tx.query(sql, params)).rows as never[] }) })),
          ) as never,
      ),
    close,
    exclusive,
  };
}

/** In memory: the demo, and the tests. Nothing is written to disk. */
export function createPgliteDb(): DumpableDb {
  const engine: Engine = { current: new PGlite() };
  const { exclusive, ...db } = wrap(engine, () => engine.current.close());
  return {
    ...db,
    dump: () => exclusive(async () => new Uint8Array(await (await engine.current.dumpDataDir('gzip')).arrayBuffer())),
    replaceWith: (dump) =>
      exclusive(async () => {
        const replacement = await PGlite.create({ loadDataDir: new Blob([dump]) });
        await engine.current.close();
        engine.current = replacement;
      }),
  };
}

/**
 * The app's database in `dataDir` (made when missing). The folder is locked
 * for this process until `close()`, so a second copy of the app is refused
 * rather than corrupting it (DataFolderInUse, with a message for people).
 */
export async function openPgliteDb(dataDir: string): Promise<FolderDb> {
  mkdirSync(dataDir, { recursive: true });
  const release = lockDataFolder(dataDir);
  const databaseDir = join(dataDir, DATABASE_DIR);
  try {
    const engine: Engine = { current: await PGlite.create(databaseDir) };
    const db = wrap(engine, async () => {
      try {
        await engine.current.close();
      } finally {
        release();
      }
    });
    const { exclusive, ...plain } = db;
    return {
      ...plain,
      dataDir,
      dump: () =>
        exclusive(async () => {
          // Everything written so far is in the files before they are copied.
          await engine.current.exec('CHECKPOINT');
          return new Uint8Array(await (await engine.current.dumpDataDir('gzip')).arrayBuffer());
        }),
      replaceWith: (dump) =>
        exclusive(async () => {
          const aside = `${databaseDir}.replaced-${Date.now()}`;
          await engine.current.close();
          renameSync(databaseDir, aside);
          try {
            engine.current = await PGlite.create(databaseDir, { loadDataDir: new Blob([dump]) });
          } catch (error) {
            // Put back what was there; the app carries on with it.
            rmSync(databaseDir, { recursive: true, force: true });
            renameSync(aside, databaseDir);
            engine.current = await PGlite.create(databaseDir);
            throw error;
          }
          if (existsSync(aside)) rmSync(aside, { recursive: true, force: true });
        }),
    };
  } catch (error) {
    release();
    throw error;
  }
}

/** Opens a dump in memory, to look inside it before anything is replaced. */
export async function openDumpInMemory(dump: Uint8Array): Promise<Db> {
  const engine = { current: await PGlite.create({ loadDataDir: new Blob([dump]) }) };
  const { exclusive: _unused, ...db } = wrap(engine, () => engine.current.close());
  return db;
}
