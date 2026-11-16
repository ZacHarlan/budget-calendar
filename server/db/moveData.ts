import type { Db, Queryable } from './client';
import { migrate } from './migrate';

/**
 * Copies every row of a Budget Calendar database into a new, empty one —
 * the one-time move from the Docker Postgres to the built-in database in a
 * data folder (scripts/move-from-postgres.ts), though any two `Db`s will do.
 *
 *  - The source is only read, inside one REPEATABLE READ, READ ONLY
 *    transaction: a consistent snapshot even if the app is running, and
 *    nothing in it is ever changed.
 *  - The target must be empty. It is migrated first, and must end up on
 *    exactly the source's migrations (an out-of-date source, or a source
 *    newer than this copy of the app, is refused).
 *  - Tables are copied in foreign-key order, inside one transaction on the
 *    target (all or nothing). Every value travels as its exact text form
 *    (`col::text` → `$n::type`), so dates never become JS Dates (no UTC
 *    drift), bigints never lose digits, and json stays as stored; bytea
 *    travels as bytes.
 *  - Every sequence (identity columns, and chat_activity) is set to the
 *    source's exact state, so new rows continue where the old ones stopped.
 *  - Then it checks, table by table: row counts, every `…_cents` column's sum
 *    per account (or in total), and a fingerprint of all rows. Any difference
 *    fails the move.
 */

export class MoveRefused extends Error {}

export interface MoveReport {
  migrations: number;
  tables: { name: string; rows: number }[];
  sequences: number;
}

interface Column {
  name: string;
  type: string;
}

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;
/**
 * Values travel as text, so both sessions must write and read it the same
 * way, whatever each server's defaults: ISO dates, UTC times, hex bytes.
 */
const TEXT_FORMATS = [`SET LOCAL DateStyle = 'ISO, YMD'`, `SET LOCAL IntervalStyle = 'postgres'`, `SET LOCAL TimeZone = 'UTC'`, `SET LOCAL bytea_output = 'hex'`, `SET LOCAL extra_float_digits = 1`];

/** Values per INSERT stay well under Postgres's 65,535 parameters; rows with pictures go one by one. */
const MAX_PARAMS = 20_000;
const MAX_ROWS = 500;

async function tablesInForeignKeyOrder(q: Queryable): Promise<string[]> {
  const { rows: tables } = await q.query<{ name: string }>(
    `SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations' ORDER BY tablename`,
  );
  const { rows: refs } = await q.query<{ child: string; parent: string }>(
    `SELECT c.relname AS child, p.relname AS parent
     FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_class p ON p.oid = k.confrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE k.contype = 'f' AND n.nspname = 'public' AND c.relname <> p.relname`,
  );
  const ordered: string[] = [];
  const pending = new Set(tables.map((table) => table.name));
  while (pending.size > 0) {
    const ready = [...pending].filter((table) => refs.every((ref) => ref.child !== table || !pending.has(ref.parent)));
    if (ready.length === 0) throw new MoveRefused(`The tables' foreign keys form a cycle (${[...pending].join(', ')}); they can't be copied in order.`);
    for (const table of ready) {
      ordered.push(table);
      pending.delete(table);
    }
  }
  return ordered;
}

async function columnsOf(q: Queryable, table: string): Promise<Column[]> {
  const { rows } = await q.query<Column>(
    `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type
     FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = $1 AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
     ORDER BY a.attnum`,
    [table],
  );
  return rows;
}

async function primaryKeyOf(q: Queryable, table: string): Promise<string[]> {
  const { rows } = await q.query<{ name: string }>(
    `SELECT a.attname AS name
     FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY (i.indkey)
     WHERE n.nspname = 'public' AND c.relname = $1 AND i.indisprimary ORDER BY array_position(i.indkey, a.attnum)`,
    [table],
  );
  return rows.map((row) => row.name);
}

async function sequencesOf(q: Queryable): Promise<string[]> {
  const { rows } = await q.query<{ name: string }>(`SELECT sequencename AS name FROM pg_sequences WHERE schemaname = 'public' ORDER BY sequencename`);
  return rows.map((row) => row.name);
}

const migrationsOf = async (q: Queryable): Promise<string[]> =>
  (await q.query<{ name: string }>('SELECT name FROM schema_migrations ORDER BY name')).rows.map((row) => row.name);

/** What a table's rows add up to: count, each cents column per account (or in total), and a fingerprint of every row. */
async function summaryOf(q: Queryable, table: string, columns: Column[]): Promise<Record<string, string>> {
  const names = new Set(columns.map((column) => column.name));
  const cents = columns.filter((column) => column.name.endsWith('_cents')).map((column) => column.name);
  const summary: Record<string, string> = {};
  summary.rows = String((await q.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${ident(table)}`)).rows[0]!.n);
  for (const column of cents) {
    const { rows } = names.has('account_id')
      ? await q.query<{ k: string }>(
          `SELECT coalesce(string_agg(account_id::text || ':' || total::text, ',' ORDER BY account_id), '') AS k
           FROM (SELECT account_id, sum(${ident(column)}) AS total FROM ${ident(table)} GROUP BY account_id) per_account`,
        )
      : await q.query<{ k: string }>(`SELECT coalesce(sum(${ident(column)})::text, '0') AS k FROM ${ident(table)}`);
    summary[`${column} by account`] = rows[0]!.k;
  }
  // Every row's text, sorted byte-wise (the two servers may sort text differently), hashed: catches any value that changed on the way.
  const { rows } = await q.query<{ h: string }>(
    `SELECT coalesce(md5(string_agg(r, E'\\n' ORDER BY r COLLATE "C")), '') AS h FROM (SELECT ${columns.map((column) => `coalesce(${ident(column.name)}::text, '∅')`).join(` || '|' || `)} AS r FROM ${ident(table)}) rows`,
  );
  summary.fingerprint = rows[0]!.h;
  return summary;
}

export async function moveData(from: Db, to: Db, log: (line: string) => void = () => undefined): Promise<MoveReport> {
  const { rows: existing } = await to.query<{ n: number }>(`SELECT count(*)::integer AS n FROM pg_tables WHERE schemaname = 'public'`);
  if (existing[0]!.n > 0) throw new MoveRefused('The target already has data in it. Pick a new, empty data folder: nothing was copied.');

  return from.transaction(async (source) => {
    // A consistent picture of the source, even while the app is using it — and nothing in it can change.
    await source.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    for (const setting of TEXT_FORMATS) await source.query(setting);
    const hasMigrations = (await source.query<{ n: number }>(`SELECT count(*)::integer AS n FROM pg_tables WHERE schemaname = 'public' AND tablename = 'schema_migrations'`)).rows[0]!.n;
    if (!hasMigrations) throw new MoveRefused('The source has no Budget Calendar data (no schema_migrations table).');
    const sourceMigrations = await migrationsOf(source);

    await migrate(to);
    const targetMigrations = await migrationsOf(to);
    const missing = targetMigrations.filter((name) => !sourceMigrations.includes(name));
    const unknown = sourceMigrations.filter((name) => !targetMigrations.includes(name));
    if (unknown.length > 0) throw new MoveRefused(`The source is newer than this copy of the app (${unknown.join(', ')}). Update the app, then move the data.`);
    if (missing.length > 0) throw new MoveRefused(`The source is out of date (missing ${missing.join(', ')}). Start the app once on it so it updates, then move the data.`);
    log(`schema: ${sourceMigrations.length} migrations on both sides`);

    const tables = await tablesInForeignKeyOrder(source);
    const report: MoveReport = { migrations: sourceMigrations.length, tables: [], sequences: 0 };

    await to.transaction(async (target) => {
      for (const setting of TEXT_FORMATS) await target.query(setting);
      for (const table of tables) {
        const columns = await columnsOf(source, table);
        const targetColumns = await columnsOf(target, table);
        const shape = (list: Column[]) => list.map((column) => `${column.name} ${column.type}`).join(', ');
        if (shape(columns) !== shape(targetColumns)) throw new MoveRefused(`The ${table} table differs between the two databases; nothing was copied.`);

        const order = (await primaryKeyOf(source, table)).map(ident).join(', ') || '1';
        const binary = columns.some((column) => column.type === 'bytea');
        const perInsert = binary ? 1 : Math.max(1, Math.min(MAX_ROWS, Math.floor(MAX_PARAMS / columns.length)));
        const select = columns.map((column) => (column.type === 'bytea' ? ident(column.name) : `${ident(column.name)}::text AS ${ident(column.name)}`)).join(', ');
        const names = columns.map((column) => ident(column.name)).join(', ');

        let copied = 0;
        for (let offset = 0; ; offset += perInsert) {
          const { rows } = await source.query<Record<string, unknown>>(`SELECT ${select} FROM ${ident(table)} ORDER BY ${order} LIMIT ${perInsert} OFFSET ${offset}`);
          if (rows.length === 0) break;
          const params: unknown[] = [];
          const tuples = rows.map((row) => {
            const slots = columns.map((column) => {
              const value = row[column.name];
              params.push(value === null || value === undefined ? null : column.type === 'bytea' ? new Uint8Array(value as Uint8Array) : value);
              return `$${params.length}::${column.type}`;
            });
            return `(${slots.join(', ')})`;
          });
          await target.query(`INSERT INTO ${ident(table)} (${names}) OVERRIDING SYSTEM VALUE VALUES ${tuples.join(', ')}`, params);
          copied += rows.length;
          if (rows.length < perInsert) break;
        }
        report.tables.push({ name: table, rows: copied });
        log(`${table}: ${copied} rows`);
      }

      // New rows continue exactly where the old ones stopped.
      const targetSequences = new Set(await sequencesOf(target));
      for (const sequence of await sequencesOf(source)) {
        if (!targetSequences.has(sequence)) throw new MoveRefused(`The sequence ${sequence} is missing from the target; nothing was copied.`);
        const { rows } = await source.query<{ last_value: string; is_called: boolean }>(`SELECT last_value::text, is_called FROM ${ident(sequence)}`);
        await target.query(`SELECT setval($1::regclass, $2::bigint, $3)`, [ident(sequence), rows[0]!.last_value, rows[0]!.is_called]);
        report.sequences += 1;
      }

      // Check before committing: any difference and nothing is kept.
      for (const table of tables) {
        const columns = await columnsOf(source, table);
        const [before, after] = [await summaryOf(source, table, columns), await summaryOf(target, table, columns)];
        for (const [check, value] of Object.entries(before)) {
          if (after[check] !== value) throw new MoveRefused(`Check failed for ${table} (${check}): the copy doesn't match the source, so nothing was kept.`);
        }
      }
      log(`checked: row counts, cents per account and every row's contents match in all ${tables.length} tables`);
    });
    return report;
  });
}
