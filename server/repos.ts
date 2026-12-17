import type {
  Account,
  AiPromptTexts,
  EnrichedTransaction,
  AppSettings,
  LegacyDump,
  LegacyImportResult,
  RecurringException,
  RecurringRule,
  RepoApi,
  Transaction,
  TransactionSearchResult,
} from '../src/types';
import { inferAccountKind } from '../src/services/accountKind';
import { applyAmountRules } from './ai/amountRules';
import { descriptionKeySql } from './ai/descriptionKey';
import type { Db, Queryable } from './db/client';

/**
 * Postgres repositories — the server-side implementation of `RepoApi`.
 * See server/db/client.ts for the query conventions (dates as ::text,
 * Number() on bigint cents, JSON via $n::text::jsonb).
 */

const CREATED_AT = `to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at`;
const ACCOUNT_COLUMNS = `id, name, kind, kind_source, apr_bps, minimum_payment_cents, starting_balance_cents, starting_balance_date::text AS starting_balance_date, simplefin_id, ${CREATED_AT}`;
const TRANSACTION_COLUMNS = `id, account_id, date::text AS date, description, amount_cents, category, source, import_hash, ${CREATED_AT}`;
/** The same transaction columns qualified with `t.`, for queries that join. */
const TRANSACTION_COLUMNS_T = `t.id, t.account_id, t.date::text AS date, t.description, t.amount_cents, t.category, t.source, t.import_hash, ${CREATED_AT.replace('created_at', 't.created_at')}`;
const RULE_COLUMNS = `id, account_id, description, amount_cents, category, frequency, start_date::text AS start_date, end_date::text AS end_date, purpose, ${CREATED_AT}`;
const EXCEPTION_COLUMNS = `id, rule_id, original_date::text AS original_date, kind, override`;

const SETTINGS_KEY = 'app-settings';
/** The user's versions of the AI prompts: their own row, so the many small settings saves never carry them. */
const AI_PROMPTS_KEY = 'ai-prompts';
const LEGACY_IMPORT_KEY = 'legacy-import';
const DEFAULT_SETTINGS: AppSettings = { lowBalanceThresholdCents: 10_000 }; // $100.00

type Row = Record<string, unknown>;

/** Drops null/undefined so optional fields are absent, as the types say. */
function compact<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null && v !== undefined)) as T;
}

const toAccount = (r: Row): Account =>
  compact({
    id: r.id as number,
    name: r.name as string,
    kind: r.kind as Account['kind'],
    kindSource: r.kind_source as Account['kindSource'],
    aprBps: r.apr_bps === null || r.apr_bps === undefined ? undefined : Number(r.apr_bps),
    minimumPaymentCents: r.minimum_payment_cents === null || r.minimum_payment_cents === undefined ? undefined : Number(r.minimum_payment_cents),
    startingBalanceCents: Number(r.starting_balance_cents),
    startingBalanceDate: r.starting_balance_date as string,
    simplefinId: r.simplefin_id as string | undefined,
    createdAt: r.created_at as string,
  });

const toTransaction = (r: Row): Transaction =>
  compact({
    id: r.id as number,
    accountId: r.account_id as number,
    date: r.date as string,
    description: r.description as string,
    amountCents: Number(r.amount_cents),
    category: r.category as string | undefined,
    source: r.source as Transaction['source'],
    importHash: r.import_hash as string | undefined,
    createdAt: r.created_at as string,
  });

const toRule = (r: Row): RecurringRule =>
  compact({
    id: r.id as number,
    accountId: r.account_id as number,
    description: r.description as string,
    amountCents: Number(r.amount_cents),
    category: r.category as string | undefined,
    frequency: r.frequency as RecurringRule['frequency'],
    startDate: r.start_date as string,
    purpose: (r.purpose as RecurringRule['purpose'] | null) ?? undefined,
    endDate: r.end_date as string | undefined,
    createdAt: r.created_at as string,
  });

const toException = (r: Row): RecurringException =>
  compact({
    id: r.id as number,
    ruleId: r.rule_id as number,
    originalDate: r.original_date as string,
    kind: r.kind as RecurringException['kind'],
    override: r.override ? compact(r.override as NonNullable<RecurringException['override']>) : undefined,
  });

/** A transaction row from a query that joined the AI's learned names. */
const toEnriched = (r: Row): EnrichedTransaction =>
  compact({
    ...toTransaction(r),
    merchant: r.merchant as string | undefined,
    effectiveCategory: r.effective_category as string | undefined,
    categoryFromAi: (r.category_from_ai as boolean | undefined) || undefined,
  });

/** A client-supplied timestamp, or null (→ server clock) when absent/invalid. */
function timestampOrNull(value: unknown): string | null {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null;
}

const json = (value: unknown): string | null => (value === null || value === undefined ? null : JSON.stringify(value));

interface ColumnSpec {
  column: string;
  cast?: string;
  encode?: (value: unknown) => unknown;
}

/** Builds `SET col = $n…` from the keys actually present in `changes`. */
async function updateById(
  db: Queryable,
  table: string,
  id: number,
  changes: Record<string, unknown>,
  columns: Record<string, ColumnSpec>,
): Promise<void> {
  const assignments: string[] = [];
  const params: unknown[] = [];
  for (const [key, spec] of Object.entries(columns)) {
    if (!(key in changes)) continue;
    const raw = changes[key] ?? null;
    params.push(spec.encode ? spec.encode(raw) : raw);
    assignments.push(`${spec.column} = $${params.length}${spec.cast ?? ''}`);
  }
  if (assignments.length === 0) return;
  params.push(id);
  await db.query(`UPDATE ${table} SET ${assignments.join(', ')} WHERE id = $${params.length}`, params);
}

const ACCOUNT_UPDATES: Record<string, ColumnSpec> = {
  name: { column: 'name' },
  // `kind` is handled apart: setting it records that the user chose it, clearing it hands it back to the bank.
  aprBps: { column: 'apr_bps' },
  minimumPaymentCents: { column: 'minimum_payment_cents' },
  startingBalanceCents: { column: 'starting_balance_cents' },
  startingBalanceDate: { column: 'starting_balance_date', cast: '::date' },
  simplefinId: { column: 'simplefin_id' },
};
const TRANSACTION_UPDATES: Record<string, ColumnSpec> = {
  accountId: { column: 'account_id' },
  date: { column: 'date', cast: '::date' },
  description: { column: 'description' },
  amountCents: { column: 'amount_cents' },
  category: { column: 'category' },
  source: { column: 'source' },
  importHash: { column: 'import_hash' },
};
const RULE_UPDATES: Record<string, ColumnSpec> = {
  accountId: { column: 'account_id' },
  description: { column: 'description' },
  amountCents: { column: 'amount_cents' },
  category: { column: 'category' },
  frequency: { column: 'frequency', cast: '::text::jsonb', encode: json },
  startDate: { column: 'start_date', cast: '::date' },
  endDate: { column: 'end_date', cast: '::date' },
  purpose: { column: 'purpose' },
};

/** Most search hits returned at once (totals still cover every match). */
const SEARCH_LIMIT = 200;

/**
 * Search terms from free text. Every term must match (AND). Each term is
 * tried two ways so punctuation never gets in the way: "hy vee", "hy-vee"
 * and "hyvee" all find "HY-VEE".
 */
function searchTerms(query: string): { spaced: string; squashed: string }[] {
  const likeEscape = (term: string) => term.replace(/[\\%_]/g, '\\$&');
  return query
    .toLowerCase()
    .split(/\s+/)
    .map((term) => term.replace(/[^\p{L}\p{N}]+/gu, ' ').trim())
    .filter(Boolean)
    .slice(0, 8)
    .map((term) => ({ spaced: `%${likeEscape(term)}%`, squashed: `%${likeEscape(term.replace(/ /g, ''))}%` }));
}

/** "45.99" / "$1,200" → cents, so a query can also find a charge by its exact amount. */
function queryAsCents(query: string): number | null {
  const match = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d{1,7})(?:\.(\d{1,2}))?$/.exec(query.trim());
  if (!match) return null;
  return Number(match[1]!.replace(/,/g, '')) * 100 + Number((match[2] ?? '').padEnd(2, '0') || 0);
}

/** Rows per INSERT statement (8 params each; far below the 65 535 limit). */
const INSERT_CHUNK = 1_000;

export interface NewTransaction extends Omit<Transaction, 'id'> {
  /** Extra bank fields (payee, memo, …) — server-side only, kept for analysis. */
  bankMeta?: Record<string, unknown>;
  /** Legacy import only: keep the original primary key. */
  id?: number;
}

async function insertTransactions(db: Queryable, txs: NewTransaction[], onConflict = ''): Promise<void> {
  const inserted: number[] = [];
  for (let start = 0; start < txs.length; start += INSERT_CHUNK) {
    const chunk = txs.slice(start, start + INSERT_CHUNK);
    const params: unknown[] = [];
    const tuples = chunk.map((tx) => {
      params.push(
        tx.id ?? null, tx.accountId, tx.date, tx.description, tx.amountCents, tx.category ?? null,
        tx.source, tx.importHash ?? null, json(tx.bankMeta), timestampOrNull(tx.createdAt),
      );
      const n = params.length - 9;
      return `(COALESCE($${n}::integer, nextval(pg_get_serial_sequence('transactions', 'id'))::integer), $${n + 1}, $${n + 2}::date, $${n + 3}, $${n + 4}, $${n + 5}, $${n + 6}, $${n + 7}, $${n + 8}::text::jsonb, COALESCE($${n + 9}::timestamptz, now()))`;
    });
    const { rows } = await db.query<{ id: number }>(
      `INSERT INTO transactions (id, account_id, date, description, amount_cents, category, source, import_hash, bank_meta, created_at)
       VALUES ${tuples.join(', ')} ${onConflict} RETURNING id`,
      params,
    );
    inserted.push(...rows.map((row) => row.id));
  }
  await applyAmountRules(db, inserted);
}

/** Repositories plus the server-only queries the bank sync and jobs need. */
export interface Repos extends RepoApi {
  /** What each AI job reads from Settings — the model and the user's prompts — in one query. */
  aiChoices(): Promise<{ model?: string; prompts: AiPromptTexts }>;
  /** The user's versions of the AI prompts (Settings › AI › Prompts); empty when none is edited. */
  getAiPrompts(): Promise<AiPromptTexts>;
  saveAiPrompts(prompts: AiPromptTexts): Promise<void>;
  listTransactionsForAccount(accountId: number): Promise<Transaction[]>;
  insertBankTransactions(txs: NewTransaction[]): Promise<void>;
  /** After a sync: an inferred kind follows the account's balance history (a user's choice is left alone). */
  reinferAccountKind(accountId: number): Promise<void>;
}

export function createRepos(db: Db): Repos {
  const insertAccount = async (q: Queryable, account: Omit<Account, 'id'> & { id?: number }): Promise<number> => {
    const { rows } = await q.query<{ id: number }>(
      `INSERT INTO accounts (id, name, kind, kind_source, apr_bps, minimum_payment_cents, starting_balance_cents, starting_balance_date, simplefin_id, created_at)
       VALUES (COALESCE($1::integer, nextval(pg_get_serial_sequence('accounts', 'id'))::integer), $2,
               -- Unspecified kind: a balance the bank reports as owed is a debt.
               COALESCE($7::text, CASE WHEN $3::bigint < 0 THEN 'debt' ELSE 'deposit' END),
               CASE WHEN $7::text IS NULL THEN 'inferred' ELSE 'user' END,
               $8, $9, $3, $4::date, $5, COALESCE($6::timestamptz, now()))
       RETURNING id`,
      [
        account.id ?? null, account.name, account.startingBalanceCents, account.startingBalanceDate, account.simplefinId ?? null,
        timestampOrNull(account.createdAt), account.kind ?? null, account.aprBps ?? null, account.minimumPaymentCents ?? null,
      ],
    );
    return rows[0]!.id;
  };

  /**
   * An inferred kind follows the account's balance history (see
   * inferAccountKind); a kind the user chose is left alone. Unclear history
   * keeps the kind it has.
   */
  const reinferAccountKind = async (q: Queryable, id: number): Promise<void> => {
    const { rows } = await q.query(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE id = $1 AND kind_source = 'inferred'`, [id]);
    if (!rows[0]) return;
    const account = toAccount(rows[0]);
    const history = (await q.query(`SELECT ${TRANSACTION_COLUMNS} FROM transactions WHERE account_id = $1`, [id])).rows.map(toTransaction);
    const kind = inferAccountKind(account, history);
    if (kind && kind !== account.kind) await q.query(`UPDATE accounts SET kind = $2 WHERE id = $1 AND kind_source = 'inferred'`, [id, kind]);
  };

  /** A kind the user chose is theirs; null hands it back to the balance history. */
  const updateAccount = async (id: number, changes: Partial<Account>): Promise<void> => {
    await db.transaction(async (tx) => {
      await updateById(tx, 'accounts', id, changes as Record<string, unknown>, ACCOUNT_UPDATES);
      if (!('kind' in changes)) return;
      if (changes.kind) {
        await tx.query(`UPDATE accounts SET kind = $2, kind_source = 'user' WHERE id = $1`, [id, changes.kind]);
      } else {
        await tx.query(`UPDATE accounts SET kind_source = 'inferred' WHERE id = $1`, [id]);
        await reinferAccountKind(tx, id);
      }
    });
  };

  const insertRule = async (q: Queryable, rule: Omit<RecurringRule, 'id'> & { id?: number }): Promise<number> => {
    const { rows } = await q.query<{ id: number }>(
      `INSERT INTO recurring_rules (id, account_id, description, amount_cents, category, frequency, start_date, end_date, purpose, created_at)
       VALUES (COALESCE($1::integer, nextval(pg_get_serial_sequence('recurring_rules', 'id'))::integer), $2, $3, $4, $5, $6::text::jsonb, $7::date, $8::date, $9, COALESCE($10::timestamptz, now()))
       RETURNING id`,
      [rule.id ?? null, rule.accountId, rule.description, rule.amountCents, rule.category ?? null, json(rule.frequency), rule.startDate, rule.endDate ?? null, rule.purpose ?? null, timestampOrNull(rule.createdAt)],
    );
    return rows[0]!.id;
  };

  const upsertException = async (q: Queryable, exception: Omit<RecurringException, 'id'>): Promise<void> => {
    await q.query(
      `INSERT INTO recurring_exceptions (rule_id, original_date, kind, override)
       VALUES ($1, $2::date, $3, $4::text::jsonb)
       ON CONFLICT (rule_id, original_date) DO UPDATE SET kind = EXCLUDED.kind, override = EXCLUDED.override`,
      [exception.ruleId, exception.originalDate, exception.kind, json(exception.override)],
    );
  };

  const readSettings = async (q: Queryable): Promise<AppSettings> => {
    const { rows } = await q.query<{ value: Partial<AppSettings> }>('SELECT value FROM settings WHERE key = $1', [SETTINGS_KEY]);
    return { ...DEFAULT_SETTINGS, ...compact(rows[0]?.value ?? {}) };
  };

  const writeSettings = async (q: Queryable, settings: AppSettings): Promise<void> => {
    await q.query(
      `INSERT INTO settings (key, value) VALUES ($1, $2::text::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [SETTINGS_KEY, json(compact(settings))],
    );
  };

  return {
    // -- accounts ----------------------------------------------------------
    listAccounts: async () =>
      (await db.query(`SELECT ${ACCOUNT_COLUMNS} FROM accounts ORDER BY name, id`)).rows.map(toAccount),
    createAccount: (account) => insertAccount(db, account),
    updateAccount,
    reinferAccountKind: (id) => reinferAccountKind(db, id),
    // Transactions, rules, and their exceptions go with it (ON DELETE CASCADE), and so do
    // the write-ups that covered it (a list of accounts can't cascade on its own).
    deleteAccount: (id) =>
      db.transaction(async (tx) => {
        await tx.query('DELETE FROM ai_reports WHERE $1 = ANY(account_ids)', [id]);
        await tx.query('DELETE FROM accounts WHERE id = $1', [id]);
      }),

    // -- transactions ------------------------------------------------------
    listTransactionsThrough: async (through, accountIds) => {
      // Joined so the calendar knows a transaction's category even when the user
      // has not set one — the same effective-category rule the reports use.
      const { rows } = await db.query(
        `SELECT ${TRANSACTION_COLUMNS_T}, c.merchant, COALESCE(NULLIF(btrim(t.category), ''), c.category) AS effective_category,
                (NULLIF(btrim(t.category), '') IS NULL AND c.category IS NOT NULL) AS category_from_ai
         FROM transactions t
         LEFT JOIN ai_description_categories c ON c.description_key = ${descriptionKeySql('t.description')}
         WHERE t.date <= $1::date AND ($2::integer[] IS NULL OR t.account_id = ANY($2::integer[])) ORDER BY t.date, t.id`,
        [through, accountIds ?? null],
      );
      return rows.map(toEnriched);
    },
    createTransaction: (tx) =>
      db.transaction(async (q) => {
        const { rows } = await q.query<{ id: number }>(
          `INSERT INTO transactions (account_id, date, description, amount_cents, category, source, import_hash, created_at)
           VALUES ($1, $2::date, $3, $4, $5, $6, $7, COALESCE($8::timestamptz, now())) RETURNING id`,
          [tx.accountId, tx.date, tx.description, tx.amountCents, tx.category ?? null, tx.source, tx.importHash ?? null, timestampOrNull(tx.createdAt)],
        );
        await applyAmountRules(q, [rows[0]!.id]);
        return rows[0]!.id;
      }),
    updateTransaction: (id, changes) => updateById(db, 'transactions', id, changes, TRANSACTION_UPDATES),
    deleteTransaction: async (id) => {
      await db.query('DELETE FROM transactions WHERE id = $1', [id]);
    },
    bulkCreateTransactions: (txs) => db.transaction((tx) => insertTransactions(tx, txs)),
    listCategories: async () => {
      const { rows } = await db.query<{ category: string }>(
        `SELECT DISTINCT btrim(category) AS category FROM transactions WHERE btrim(category) <> ''`,
      );
      return rows.map((row) => row.category).sort((a, b) => a.localeCompare(b));
    },
    searchTransactions: async (query, accountIds): Promise<TransactionSearchResult> => {
      const terms = searchTerms(query);
      const cents = queryAsCents(query);
      if (terms.length === 0 && cents === null) return { hits: [], totalCount: 0, totalCents: 0 };

      // One searchable text per row: the bank text, the AI's merchant name, and the
      // EFFECTIVE category (the user's wins over the AI's) — lower-cased, punctuation → spaces.
      const params: unknown[] = [accountIds ?? null, cents];
      const textMatch = terms
        .map(({ spaced, squashed }) => {
          params.push(spaced, squashed);
          return `(haystack LIKE $${params.length - 1} ESCAPE '\\' OR replace(haystack, ' ', '') LIKE $${params.length} ESCAPE '\\')`;
        })
        .join(' AND ');
      params.push(SEARCH_LIMIT);

      const { rows } = await db.query(
        `WITH candidates AS (
           SELECT t.id, t.account_id, t.date, t.description, t.amount_cents, t.category, t.source, t.import_hash, t.created_at,
                  c.merchant, COALESCE(NULLIF(btrim(t.category), ''), c.category) AS effective_category,
                  (NULLIF(btrim(t.category), '') IS NULL AND c.category IS NOT NULL) AS category_from_ai,
                  regexp_replace(lower(concat_ws(' ', t.description, c.merchant, COALESCE(NULLIF(btrim(t.category), ''), c.category))), '[^[:alnum:]]+', ' ', 'g') AS haystack
           FROM transactions t
           LEFT JOIN ai_description_categories c ON c.description_key = ${descriptionKeySql('t.description')}
           WHERE $1::integer[] IS NULL OR t.account_id = ANY($1::integer[])
         ), matches AS (
           SELECT * FROM candidates
           WHERE ${textMatch ? `(${textMatch})` : 'false'} OR ($2::bigint IS NOT NULL AND abs(amount_cents) = $2)
         )
         SELECT ${TRANSACTION_COLUMNS}, merchant, effective_category, category_from_ai,
                count(*) OVER () AS total_count, sum(amount_cents) OVER () AS total_cents,
                min(date) OVER ()::text AS first_date, max(date) OVER ()::text AS last_date
         FROM matches ORDER BY date DESC, id DESC LIMIT $${params.length}`,
        params,
      );
      const first = rows[0];
      return {
        hits: rows.map(toEnriched),
        totalCount: Number(first?.total_count ?? 0),
        totalCents: Number(first?.total_cents ?? 0),
        ...(first && { firstDate: first.first_date as string, lastDate: first.last_date as string }),
      };
    },
    listTransactionsByCategory: async (periodStart, periodEnd, category, accountIds) => {
      // Same effective-category rule as the report's aggregates (server/ai/reportService.ts).
      const { rows } = await db.query(
        `WITH categorized AS (
           SELECT t.id, t.account_id, t.date, t.description, t.amount_cents, t.category, t.source, t.import_hash, t.created_at,
                  c.merchant, COALESCE(NULLIF(btrim(t.category), ''), c.category, 'Uncategorized') AS effective_category,
                  (NULLIF(btrim(t.category), '') IS NULL AND c.category IS NOT NULL) AS category_from_ai
           FROM transactions t
           LEFT JOIN ai_description_categories c ON c.description_key = ${descriptionKeySql('t.description')}
           WHERE t.date BETWEEN $1::date AND $2::date AND ($4::integer[] IS NULL OR t.account_id = ANY($4::integer[]))
         )
         SELECT ${TRANSACTION_COLUMNS}, merchant, effective_category, category_from_ai FROM categorized
         WHERE effective_category = $3 ORDER BY date DESC, id DESC`,
        [periodStart, periodEnd, category, accountIds ?? null],
      );
      return rows.map(toEnriched);
    },
    listTransactionsForAccount: async (accountId) => {
      const { rows } = await db.query(`SELECT ${TRANSACTION_COLUMNS} FROM transactions WHERE account_id = $1`, [accountId]);
      return rows.map(toTransaction);
    },
    insertBankTransactions: (txs) => db.transaction((tx) => insertTransactions(tx, txs)),

    // -- recurring ---------------------------------------------------------
    listRules: async (accountIds) => {
      const { rows } = await db.query(
        `SELECT ${RULE_COLUMNS} FROM recurring_rules WHERE ($1::integer[] IS NULL OR account_id = ANY($1::integer[])) ORDER BY id`,
        [accountIds ?? null],
      );
      return rows.map(toRule);
    },
    createRule: (rule) => insertRule(db, rule),
    createRules: (rules) =>
      db.transaction(async (tx) => {
        const ids: number[] = [];
        for (const rule of rules) ids.push(await insertRule(tx, rule));
        return ids;
      }),
    updateRule: (id, changes) => updateById(db, 'recurring_rules', id, changes, RULE_UPDATES),
    // Its exceptions go with it (ON DELETE CASCADE) — "delete entire series".
    deleteRule: async (id) => {
      await db.query('DELETE FROM recurring_rules WHERE id = $1', [id]);
    },
    listExceptions: async () =>
      (await db.query(`SELECT ${EXCEPTION_COLUMNS} FROM recurring_exceptions ORDER BY id`)).rows.map(toException),
    putException: (exception) => upsertException(db, exception),

    // -- settings ----------------------------------------------------------
    getSettings: () => readSettings(db),
    saveSettings: (settings) => writeSettings(db, settings),

    aiChoices: async () => {
      const { rows } = await db.query<{ key: string; value: { aiModel?: string } & AiPromptTexts }>('SELECT key, value FROM settings WHERE key IN ($1, $2)', [SETTINGS_KEY, AI_PROMPTS_KEY]);
      const model = rows.find((row) => row.key === SETTINGS_KEY)?.value.aiModel;
      return { ...(model && { model }), prompts: rows.find((row) => row.key === AI_PROMPTS_KEY)?.value ?? {} };
    },
    getAiPrompts: async () => {
      const { rows } = await db.query<{ value: AiPromptTexts }>('SELECT value FROM settings WHERE key = $1', [AI_PROMPTS_KEY]);
      return rows[0]?.value ?? {};
    },
    saveAiPrompts: async (prompts) => {
      await db.query(
        `INSERT INTO settings (key, value) VALUES ($1, $2::text::jsonb)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [AI_PROMPTS_KEY, json(compact(prompts))],
      );
    },

    // -- one-time move from the browser's IndexedDB --------------------------
    importLegacyData: (dump: LegacyDump): Promise<LegacyImportResult> =>
      db.transaction(async (tx) => {
        const marker = await tx.query('SELECT 1 FROM settings WHERE key = $1', [LEGACY_IMPORT_KEY]);
        if (marker.rows.length > 0) throw new ConflictError('Browser data was already imported into Postgres.');

        // On an empty database ids are preserved (CSV dedup hashes embed the
        // account id, so re-importing an old file still dedups). Otherwise
        // rows get fresh ids and references are remapped.
        const existing = await tx.query<{ n: number }>('SELECT count(*)::integer AS n FROM accounts');
        const preserveIds = existing.rows[0]!.n === 0;

        const accountIds = new Map<number, number>();
        for (const account of dump.accounts) {
          const { id: oldId, ...rest } = account;
          // A link another account already holds stays with that account.
          const taken = rest.simplefinId
            ? (await tx.query('SELECT 1 FROM accounts WHERE simplefin_id = $1', [rest.simplefinId])).rows.length > 0
            : false;
          const newId = await insertAccount(tx, {
            ...rest,
            simplefinId: taken ? undefined : rest.simplefinId,
            id: preserveIds ? oldId : undefined,
          });
          accountIds.set(oldId!, newId);
        }

        const transactions = dump.transactions.flatMap((t): NewTransaction[] => {
          const accountId = accountIds.get(t.accountId);
          return accountId === undefined ? [] : [{ ...t, accountId, id: preserveIds ? t.id : undefined }];
        });
        await insertTransactions(tx, transactions, 'ON CONFLICT DO NOTHING');

        const ruleIds = new Map<number, number>();
        for (const rule of dump.recurringRules) {
          const accountId = accountIds.get(rule.accountId);
          if (accountId === undefined) continue;
          const { id: oldId, ...rest } = rule;
          ruleIds.set(oldId!, await insertRule(tx, { ...rest, accountId, id: preserveIds ? oldId : undefined }));
        }

        let exceptions = 0;
        for (const exception of dump.recurringExceptions) {
          const ruleId = ruleIds.get(exception.ruleId);
          if (ruleId === undefined) continue;
          await upsertException(tx, { ...exception, ruleId });
          exceptions += 1;
        }

        if (preserveIds) {
          for (const table of ['accounts', 'transactions', 'recurring_rules']) {
            await tx.query(
              `SELECT setval(pg_get_serial_sequence('${table}', 'id'), GREATEST((SELECT COALESCE(max(id), 0) FROM ${table}), 1))`,
            );
          }
        }

        const hasSettings = (await tx.query('SELECT 1 FROM settings WHERE key = $1', [SETTINGS_KEY])).rows.length > 0;
        if (dump.settings && !hasSettings) await writeSettings(tx, dump.settings);

        const result: LegacyImportResult = {
          accounts: accountIds.size,
          transactions: transactions.length,
          recurringRules: ruleIds.size,
          recurringExceptions: exceptions,
        };
        await tx.query('INSERT INTO settings (key, value) VALUES ($1, $2::text::jsonb)', [
          LEGACY_IMPORT_KEY,
          json({ importedAt: new Date().toISOString(), ...result }),
        ]);
        return result;
      }),
  };
}

/** The request is valid but conflicts with current state (HTTP 409). */
export class ConflictError extends Error {}
