import type { Pool } from 'pg';

/**
 * The narrow database surface the server depends on. Production wraps a
 * node-postgres Pool; tests wrap PGlite (real Postgres, in-process) — so
 * repositories are exercised against actual SQL without needing Docker.
 *
 * Conventions every query follows (they keep both drivers identical and
 * uphold the domain invariants):
 *  - `date` columns are selected as `::text` — never materialized as JS
 *    Date objects (UTC drift moves transactions across days).
 *  - `bigint` cents are mapped with Number() (drivers return string/BigInt).
 *  - JSON parameters are passed as `JSON.stringify(x)` into `$n::text::jsonb`.
 */
export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export interface Db extends Queryable {
  /** Which engine: the built-in one in a data folder (or in memory), or a Postgres server. */
  readonly kind: 'pglite' | 'postgres';
  /** Runs a multi-statement SQL script (migrations). */
  exec(sql: string): Promise<void>;
  transaction<T>(work: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function createPgDb(pool: Pool): Db {
  return {
    kind: 'postgres',
    query: async (sql, params) => {
      const result = await pool.query(sql, params);
      return { rows: result.rows };
    },
    exec: async (sql) => {
      await pool.query(sql);
    },
    transaction: async (work) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work({
          query: async (sql, params) => ({ rows: (await client.query(sql, params)).rows }),
        });
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}
