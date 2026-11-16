import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db, Queryable } from './client';

/**
 * Forward-only SQL migrations: every `server/migrations/NNN_name.sql` runs
 * once, in filename order, recorded in `schema_migrations`. Never edit an
 * applied migration — add a new file.
 */

// Beside this file's folder in the source tree (server/migrations); beside the bundle when built (dist-server/migrations).
const here = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = [join(here, '../migrations'), join(here, 'migrations')].find((dir) => existsSync(dir)) ?? join(here, '../migrations');

/** Every migration this copy of the app has, in order: what a database is up to date with. */
export function knownMigrations(): string[] {
  return readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
}

/** The migrations `db` has run; empty for a new database. */
export async function appliedMigrations(db: Queryable): Promise<string[]> {
  const { rows } = await db.query<{ n: number }>(`SELECT count(*)::integer AS n FROM pg_tables WHERE schemaname = 'public' AND tablename = 'schema_migrations'`);
  if (!rows[0]!.n) return [];
  return (await db.query<{ name: string }>('SELECT name FROM schema_migrations ORDER BY name')).rows.map((row) => row.name);
}

export async function migrate(db: Db): Promise<string[]> {
  await db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
  );
  const { rows } = await db.query<{ name: string }>('SELECT name FROM schema_migrations');
  const applied = new Set(rows.map((row) => row.name));

  const ran: string[] = [];
  for (const name of knownMigrations()) {
    if (applied.has(name)) continue;
    if (!/^[\w.-]+$/.test(name)) throw new Error(`Bad migration filename: ${name}`);
    // Schema change + bookkeeping row commit together, or not at all.
    await db.exec(
      `BEGIN;\n${readFileSync(join(MIGRATIONS_DIR, name), 'utf8')}\nINSERT INTO schema_migrations (name) VALUES ('${name}');\nCOMMIT;`,
    );
    ran.push(name);
  }
  return ran;
}
