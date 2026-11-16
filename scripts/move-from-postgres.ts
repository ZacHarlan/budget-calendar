/**
 * npm run move-data [-- --to <folder>]
 *
 * The one-time move from a Postgres server (the Docker one, or DATABASE_URL)
 * into the built-in database in a data folder (BUDGET_DATA_DIR, or data/
 * beside .env; --to picks another). The Postgres data is only read — the
 * Docker volume is left exactly as it was — and the folder must be new or
 * empty. Every row is copied and checked (server/db/moveData.ts); if
 * anything doesn't match, the half-made copy is removed and nothing changes.
 *
 * Moving does not switch the app over: that is a separate, deliberate step
 * printed at the end (take BUDGET_DB_PASSWORD / DATABASE_URL out of .env).
 */
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { createPgDb } from '../server/db/client';
import { DataFolderInUse } from '../server/db/lock';
import { moveData, MoveRefused } from '../server/db/moveData';
import { DATABASE_DIR, openPgliteDb } from '../server/db/pglite';
import { loadConfig } from '../server/env';

const fail = (message: string): never => {
  console.error(`❌ ${message}`);
  process.exit(1);
};

const config = loadConfig(resolve(process.cwd(), '.env'));
const toAt = process.argv.indexOf('--to');
const target = resolve(toAt >= 0 && process.argv[toAt + 1] ? process.argv[toAt + 1]! : config.dataDir);
const databaseDir = join(target, DATABASE_DIR);

if (!config.databaseUrl) fail('Nothing to move from: .env names no Postgres server (BUDGET_DB_PASSWORD for the Docker one, or DATABASE_URL).');
if (existsSync(databaseDir) && readdirSync(databaseDir).length > 0) {
  fail(`${target} already holds a database. Pick an empty folder (npm run move-data -- --to <folder>), or move that one aside first.`);
}
const madeFolder = !existsSync(target);

console.log(`▶ Moving the data from the Postgres server into ${target}`);
const source = createPgDb(new pg.Pool({ connectionString: config.databaseUrl, max: 2 }));
let moved = false;
try {
  const copy = await openPgliteDb(target);
  try {
    const report = await moveData(source, copy, (line) => console.log(`  ${line}`));
    const rows = report.tables.reduce((sum, table) => sum + table.rows, 0);
    console.log(`✅ Moved ${rows.toLocaleString('en-US')} rows in ${report.tables.length} tables, ${report.sequences} sequences — every check matched.`);
    moved = true;
  } finally {
    await copy.close();
  }
} catch (error) {
  if (error instanceof MoveRefused || error instanceof DataFolderInUse) console.error(`❌ ${error.message}`);
  else console.error('❌ The move failed:', error instanceof Error ? error.message : error);
} finally {
  await source.close();
  if (!moved) {
    // Remove only what this run made: the database folder (it was empty or absent), and the folder itself if it was new.
    rmSync(databaseDir, { recursive: true, force: true });
    if (madeFolder) rmSync(target, { recursive: true, force: true });
  }
}
if (!moved) process.exit(1);

console.log(`
The Postgres data is untouched. The app still uses it until you switch:
  1. Stop the app.
  2. In .env, put a # in front of BUDGET_DB_PASSWORD (and DATABASE_URL, if set)${toAt >= 0 ? `,\n     and set BUDGET_DATA_DIR=${target}` : ''}.
  3. Run: bash init.sh   (it now opens the built-in database — no Docker)
To go back, remove the # again.`);
