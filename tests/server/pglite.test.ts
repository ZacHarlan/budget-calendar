import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { DataFolderInUse, LOCK_FILE, lockDataFolder } from '../../server/db/lock';
import { migrate } from '../../server/db/migrate';
import { createPgliteDb, openPgliteDb } from '../../server/db/pglite';
import { createRepos } from '../../server/repos';

const folder = () => join(mkdtempSync(join(tmpdir(), 'budget-data-')), 'data');
/** Creating a database on disk (and migrating it) takes seconds when the whole suite runs at once. */
const DISK = 60_000;

describe('the built-in database in a data folder', () => {
  test('what is written survives closing and reopening', async () => {
    const dir = folder();
    const first = await openPgliteDb(dir);
    expect(first.kind).toBe('pglite');
    await migrate(first);
    await createRepos(first).createAccount({ name: 'Acme Checking', startingBalanceCents: 12_345, startingBalanceDate: '2026-10-01', createdAt: '' });
    await first.close();
    expect(existsSync(join(dir, LOCK_FILE))).toBe(false); // released on close

    const again = await openPgliteDb(dir);
    expect(await migrate(again)).toEqual([]); // nothing left to apply
    expect((await createRepos(again).listAccounts()).map((account) => [account.name, account.startingBalanceCents])).toEqual([['Acme Checking', 12_345]]);
    await again.close();
  }, DISK);

  test('a folder another copy has open is refused with a plain message; it opens once that copy closes', async () => {
    const dir = folder();
    const open = await openPgliteDb(dir);
    await expect(openPgliteDb(dir)).rejects.toThrow(DataFolderInUse);
    await expect(openPgliteDb(dir)).rejects.toThrow(/already running with this data .* Close the other copy/);
    await open.close();
    await (await openPgliteDb(dir)).close();
  }, DISK);

  test('a lock left by a process that is gone (a crash) is taken over', () => {
    const dir = folder();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, LOCK_FILE), JSON.stringify({ pid: 4242 }));
    expect(() => lockDataFolder(dir, { pid: 7, running: (pid) => pid !== 4242 })).not.toThrow();
    // …but one held by a running process is not.
    expect(() => lockDataFolder(dir, { pid: 8, running: () => true })).toThrow(DataFolderInUse);
  });

  test('REGRESSION GUARD: a query on the outer handle inside a transaction fails at once instead of waiting forever', async () => {
    const db = createPgliteDb();
    await expect(db.transaction(async () => db.query('SELECT 1'))).rejects.toThrow(/transaction’s own handle/);
    // The transaction's own handle works, and the database is usable afterwards.
    expect(await db.transaction(async (tx) => (await tx.query<{ n: number }>('SELECT 1 AS n')).rows[0]!.n)).toBe(1);
    expect((await db.query<{ n: number }>('SELECT 2 AS n')).rows[0]!.n).toBe(2);
    await db.close();
  });
});
