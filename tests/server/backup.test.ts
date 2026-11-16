import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { BackupRefused, createBackups, KEEP } from '../../server/backup';
import type { Db } from '../../server/db/client';
import { appliedMigrations, knownMigrations, migrate } from '../../server/db/migrate';
import { createPgliteDb, type DumpableDb, openPgliteDb } from '../../server/db/pglite';
import { getDemoBackend, getTestBackend, resetTestBackend } from '../support/backend';

/** Databases on disk, and a few of them, take seconds when the whole suite runs at once. */
const SLOW = 120_000;
const MIGRATIONS = new URL('../../server/migrations/', import.meta.url);

/** A folder like the per-user one: .env (with secrets) beside data/ and backups/. */
function home() {
  const folder = mkdtempSync(join(tmpdir(), 'budget-backup-'));
  writeFileSync(join(folder, '.env'), 'ANTHROPIC_API_KEY=sk-ant-never-in-a-backup\nSIMPLEFIN_ACCESS_URL=https://u:hunter2-bank@bridge.test/x\n');
  return { dataDir: join(folder, 'data'), backupsDir: join(folder, 'backups') };
}
const names = async (db: Db) => (await db.query<{ name: string }>('SELECT name FROM accounts ORDER BY id')).rows.map((row) => row.name);
const addAccount = (db: Db, name: string) => db.query(`INSERT INTO accounts (name, starting_balance_cents, starting_balance_date) VALUES ($1, 0, '2026-10-01')`, [name]);

/** A database that has run every migration but the newest — what an older version of the app left. */
async function olderDatabase(): Promise<DumpableDb> {
  const db = createPgliteDb();
  await db.exec('CREATE TABLE schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  for (const name of knownMigrations().slice(0, -1)) {
    await db.exec(`BEGIN;\n${readFileSync(new URL(name, MIGRATIONS), 'utf8')}\nINSERT INTO schema_migrations (name) VALUES ('${name}');\nCOMMIT;`);
  }
  return db;
}

describe('backups of the built-in database', () => {
  test('back up, change things, restore: it’s all back — behind the same handle, with what was there saved first', async () => {
    const { dataDir, backupsDir } = home();
    const db = await openPgliteDb(dataDir);
    await migrate(db);
    await addAccount(db, 'Acme Checking');
    const backups = createBackups({ db, backupsDir });
    const { bytes, fileName } = await backups.download();
    expect(fileName).toMatch(/^budget-calendar-backup-\d{4}-\d{2}-\d{2}\.tar\.gz$/);

    await db.query('DELETE FROM accounts');
    await addAccount(db, 'Made after the backup');
    expect(await backups.restore(bytes)).toEqual({ applied: [] });
    expect(await names(db)).toEqual(['Acme Checking']);
    // The handle everything holds still works.
    await addAccount(db, 'Northwind Savings');
    expect(await names(db)).toEqual(['Acme Checking', 'Northwind Savings']);
    // What was replaced was kept, as a backup that can be restored in turn.
    const kept = readdirSync(backupsDir).filter((name) => name.startsWith('before-restore-'));
    expect(kept).toHaveLength(1);
    await backups.restore(readFileSync(join(backupsDir, kept[0]!)));
    expect(await names(db)).toEqual(['Made after the backup']);
    await db.close();
  }, SLOW);

  test('nothing from .env is ever in a backup: no key, no bank connection', async () => {
    const { dataDir, backupsDir } = home();
    const db = await openPgliteDb(dataDir);
    await migrate(db);
    const contents = gunzipSync(Buffer.from((await createBackups({ db, backupsDir }).download()).bytes)).toString('latin1');
    expect(contents).toContain('PG_VERSION'); // it is the database…
    for (const secret of ['sk-ant-never-in-a-backup', 'hunter2-bank', 'ANTHROPIC_API_KEY', 'SIMPLEFIN_ACCESS_URL']) expect(contents).not.toContain(secret);
    await db.close();
  }, SLOW);

  test('a backup from a newer version is refused, and nothing changes; an older one is brought up to date', async () => {
    const db = createPgliteDb();
    await migrate(db);
    await addAccount(db, 'Current data');
    const backups = createBackups({ db, backupsDir: home().backupsDir });

    const future = createPgliteDb();
    await migrate(future);
    await future.query(`INSERT INTO schema_migrations (name) VALUES ('999_from_the_future.sql')`);
    const newer = await future.dump();
    await expect(backups.restore(newer)).rejects.toThrow(BackupRefused);
    await expect(backups.restore(newer)).rejects.toThrow(/newer version of Budget Calendar/);
    expect(await names(db)).toEqual(['Current data']);

    const older = await olderDatabase();
    await addAccount(older, 'From an older version');
    const { applied } = await backups.restore(await older.dump());
    expect(applied).toEqual([knownMigrations().at(-1)]);
    expect(await appliedMigrations(db)).toEqual(knownMigrations());
    expect(await names(db)).toEqual(['From an older version']);
    await Promise.all([db.close(), future.close(), older.close()]);
  }, SLOW);

  test('a file that isn’t a backup is refused plainly', async () => {
    const db = createPgliteDb();
    await migrate(db);
    const backups = createBackups({ db, backupsDir: home().backupsDir });
    await expect(backups.restore(new Uint8Array([1, 2, 3, 4, 5]))).rejects.toThrow(/isn’t a Budget Calendar backup/);
    const other = createPgliteDb(); // a database, but not ours
    await other.exec('CREATE TABLE notes (body text)');
    await expect(backups.restore(await other.dump())).rejects.toThrow(/isn’t a Budget Calendar backup/);
    await Promise.all([db.close(), other.close()]);
  }, SLOW);

  test('daily: at most one a day, and the last 7 kept', async () => {
    const db = createPgliteDb();
    await migrate(db);
    const { backupsDir } = home();
    let clock = Date.parse('2026-10-01T09:00:00Z');
    const backups = createBackups({ db, backupsDir, now: () => clock });
    expect(await backups.ensureDaily()).toBe('daily-2026-10-01T09-00-00.tar.gz');
    clock += 3_600_000;
    expect(await backups.ensureDaily()).toBeNull();
    for (let day = 1; day <= 9; day += 1) {
      clock = Date.parse('2026-10-01T09:00:00Z') + day * 24 * 3_600_000;
      await backups.ensureDaily();
    }
    const daily = readdirSync(backupsDir).filter((name) => name.startsWith('daily-')).sort();
    expect(daily).toHaveLength(KEEP);
    expect(daily[0]).toBe('daily-2026-10-04T09-00-00.tar.gz');
    const status = backups.status();
    expect(status.supported && status.automatic.map((backup) => backup.kind)).toEqual(Array(KEEP).fill('daily'));
    await db.close();
  }, SLOW);

  test('before an update runs new migrations, the data as it was is backed up — not for a new database, nor when up to date', async () => {
    const older = await olderDatabase();
    const { backupsDir } = home();
    expect(await createBackups({ db: older, backupsDir }).beforeMigrations()).toMatch(/^before-update-/);
    await migrate(older);
    expect(await createBackups({ db: older, backupsDir }).beforeMigrations()).toBeNull();
    expect(await createBackups({ db: createPgliteDb(), backupsDir }).beforeMigrations()).toBeNull();
    await older.close();
  }, SLOW);

  test('with a Postgres server, the server’s own tools do it', async () => {
    const postgres = { ...createPgliteDb(), kind: 'postgres' as const, dump: undefined, replaceWith: undefined } as unknown as Db;
    const backups = createBackups({ db: postgres, backupsDir: home().backupsDir });
    expect(backups.status()).toEqual({ supported: false, reason: expect.stringMatching(/Postgres server.*pg_dump/) });
    await expect(backups.download()).rejects.toThrow(/pg_dump/);
    expect(await backups.ensureDaily()).toBeNull();
  });
});

describe('the backup endpoints', () => {
  test('download, restore through the API; empty and oversized files refused; never in the demo', async () => {
    await resetTestBackend();
    const backend = await getTestBackend();
    await addAccount(backend.db, 'Acme Checking');
    const call = (path: string, init?: RequestInit) => backend.app.fetch(new Request(`http://localhost/api/${path}`, init));

    const download = await call('backup');
    expect(download.status).toBe(200);
    expect(download.headers.get('content-type')).toBe('application/gzip');
    expect(download.headers.get('content-disposition')).toMatch(/^attachment; filename="budget-calendar-backup-/);
    const bytes = new Uint8Array(await download.arrayBuffer());

    await backend.db.query('DELETE FROM accounts');
    const restored = await call('backup/restore', { method: 'POST', headers: { 'Content-Type': 'application/gzip' }, body: bytes });
    expect(restored.status).toBe(200);
    expect(await names(backend.db)).toEqual(['Acme Checking']);

    expect((await call('backup/restore', { method: 'POST', body: new Uint8Array() })).status).toBe(400);
    expect((await call('backup/restore', { method: 'POST', body: new Uint8Array(6 * 1024 * 1024) })).status).toBe(413);

    const demo = (await getDemoBackend()).app;
    const inDemo = (path: string, init?: RequestInit) => demo.fetch(new Request(`http://localhost/api/${path}`, init));
    expect((await inDemo('backup')).status).toBe(403);
    expect((await inDemo('backup/restore', { method: 'POST', body: bytes })).status).toBe(403);
    expect(await (await inDemo('backup/status')).json()).toMatchObject({ supported: false });
  }, SLOW);
});
