import { createHash } from 'node:crypto';
import type { Account, AccountKind, EnrichedTransaction, ImportBatch, ISODate, OfxImportResult, OfxPreview } from '../../src/types';
import { addDaysISO, dayIndex, todayISO } from '../../src/services/dateUtils';
import { applyAmountRules } from '../ai/amountRules';
import type { AfterImport } from '../bankSync';
import type { Db } from '../db/client';
import type { Repos } from '../repos';
import { SAME_TRANSACTION_DAYS } from '../simplefinSync';
import { type OfxStatement, type OfxTransaction, parseOfx } from './ofx';

/**
 * History from a bank's OFX export — for the months before bank sync began,
 * or instead of it. It adds rows to an account that exists, or makes the
 * account from the file ("New account": named from it, typed from it, and
 * anchored on its ledger balance and date, so the running balance on that
 * date is the bank's). It never counts a transaction twice:
 *
 *  - a row keeps the bank's own id (`import_hash` "ofx:<FITID>"), so the same
 *    file, or two overlapping ones, import each transaction once;
 *  - a row the bank sync already brought in (its own ids differ) is found by
 *    the same amount within a few days, one-to-one, closest date first.
 */


const hashOf = (row: OfxTransaction) =>
  `ofx:${row.fitId ?? createHash('sha256').update(`${row.date}|${row.amountCents}|${row.description}`).digest('hex').slice(0, 32)}`;

interface Sorted {
  fresh: OfxTransaction[];
  duplicates: number;
}

/** Which of a statement's rows the account doesn't have yet. */
function sortOut(statement: OfxStatement, existing: EnrichedTransaction[]): Sorted {
  const hashes = new Set(existing.map((tx) => tx.importHash).filter(Boolean));
  const used = new Set<EnrichedTransaction>();
  const seen = new Set<string>();
  const fresh: OfxTransaction[] = [];
  let duplicates = 0;
  for (const row of [...statement.transactions].sort((a, b) => a.date.localeCompare(b.date))) {
    const hash = hashOf(row);
    if (hashes.has(hash) || seen.has(hash)) {
      duplicates += 1;
      continue;
    }
    seen.add(hash);
    const day = dayIndex(row.date);
    const twin = existing
      .filter((tx) => !used.has(tx) && tx.amountCents === row.amountCents && Math.abs(dayIndex(tx.date) - day) <= SAME_TRANSACTION_DAYS)
      .sort((a, b) => Math.abs(dayIndex(a.date) - day) - Math.abs(dayIndex(b.date) - day))[0];
    if (twin) {
      used.add(twin);
      duplicates += 1;
    } else fresh.push(row);
  }
  return { fresh, duplicates };
}

const TYPE_NAMES: Record<string, string> = { CHECKING: 'Checking', SAVINGS: 'Savings', MONEYMRKT: 'Money market', CREDITLINE: 'Credit line' };

/** The account "New account" makes: "Acme Bank – Checking (1234)", like a synced one; a card or credit line is a debt. */
export function newAccountFrom(statement: OfxStatement): { name: string; kind: AccountKind } {
  const last4 = statement.accountId.replace(/\W/g, '').slice(-4);
  const type = statement.kind === 'card' ? 'Credit card' : (TYPE_NAMES[statement.accountType ?? ''] ?? 'Account');
  const name = `${statement.bank ? `${statement.bank} – ` : ''}${type}${last4 ? ` (${last4})` : ''}`.slice(0, 200);
  return { name, kind: statement.kind === 'card' || statement.accountType === 'CREDITLINE' ? 'debt' : 'deposit' };
}

/**
 * Where a new account's running balance is anchored: the file's ledger
 * balance on its date (every row up to then is already in it). A file with
 * no balance starts at 0 the day before its first row.
 */
function anchorOf(statement: OfxStatement, today: ISODate): { startingBalanceCents: number; startingBalanceDate: ISODate } {
  if (statement.balance) return { startingBalanceCents: statement.balance.amountCents, startingBalanceDate: statement.balance.date };
  const first = span(statement)?.[0];
  return { startingBalanceCents: 0, startingBalanceDate: first ? addDaysISO(first, -1) : today };
}

const span = (statement: OfxStatement): [ISODate, ISODate] | null => {
  const dates = statement.transactions.map((row) => row.date).sort();
  return dates.length ? [dates[0]!, dates.at(-1)!] : null;
};

export type OfxImporter = ReturnType<typeof createOfxImporter>;

export function createOfxImporter({ db, repos, afterImport }: { db: Db; repos: Repos; afterImport?: AfterImport }) {
  /** Each account's rows around the statement's dates. */
  async function load(statements: OfxStatement[]): Promise<{ accounts: Account[]; byAccount: Map<number, EnrichedTransaction[]> }> {
    const accounts = await repos.listAccounts();
    const last = statements.flatMap((statement) => span(statement)?.[1] ?? []).sort().at(-1);
    const transactions = last ? await repos.listTransactionsThrough(addDaysISO(last, SAME_TRANSACTION_DAYS)) : [];
    const byAccount = new Map<number, EnrichedTransaction[]>();
    for (const tx of transactions) byAccount.set(tx.accountId, [...(byAccount.get(tx.accountId) ?? []), tx]);
    return { accounts, byAccount };
  }

  return {
    /** What the file holds, and for each account it could go into, how much of it is new. Nothing is written. */
    async preview(text: string): Promise<OfxPreview> {
      const statements = parseOfx(text);
      const { accounts, byAccount } = await load(statements);
      return {
        statements: statements.map((statement, index) => {
          const counts = Object.fromEntries(
            accounts.map((account) => {
              const sorted = sortOut(statement, byAccount.get(account.id!) ?? []);
              return [account.id!, { newCount: sorted.fresh.length, duplicateCount: sorted.duplicates }];
            }),
          );
          // The account it overlaps most is the one it is; failing that, the one named with its last digits.
          const byOverlap = [...accounts].sort((a, b) => counts[b.id!]!.duplicateCount - counts[a.id!]!.duplicateCount)[0];
          const last4 = statement.accountId.replace(/\D/g, '').slice(-4);
          const byName = last4.length === 4 ? accounts.find((account) => account.name.includes(last4)) : undefined;
          const suggested = byOverlap && counts[byOverlap.id!]!.duplicateCount > 0 ? byOverlap : byName;
          const dates = span(statement);
          return {
            index,
            accountHint: `…${statement.accountId.slice(-4)}`,
            kind: statement.kind,
            transactionCount: statement.transactions.length,
            ...(dates && { from: dates[0], to: dates[1] }),
            ...(statement.balance && { balance: statement.balance }),
            suggestedAccountId: suggested?.id ?? null,
            newAccount: newAccountFrom(statement),
            byAccount: counts,
          };
        }),
      };
    },

    /** Adds each statement's new rows to the account chosen for it — or to one made from it ('new'); null: skipped. */
    async commit(text: string, choices: Record<number, number | 'new' | null>, fileName?: string): Promise<OfxImportResult> {
      const statements = parseOfx(text);
      const { accounts, byAccount } = await load(statements);
      const result: OfxImportResult = { accounts: [], categorizing: false };
      const fresh: string[] = [];
      for (const [index, statement] of statements.entries()) {
        const choice = choices[index];
        const create = choice === 'new';
        const existing = accounts.find((candidate) => candidate.id === choice);
        if (!create && !existing) continue;
        const sorted = sortOut(statement, create ? [] : (byAccount.get(existing!.id!) ?? []));
        let imported = 0;
        const added: number[] = [];
        let account = existing ?? { id: 0, ...newAccountFrom(statement) };
        await db.transaction(async (tx) => {
          if (create) {
            // The account and its history arrive together, or not at all. Its kind is the file's, re-judged later like a synced one's.
            const { name, kind } = newAccountFrom(statement);
            const anchor = anchorOf(statement, todayISO());
            const id = (
              await tx.query<{ id: number }>(
                `INSERT INTO accounts (name, kind, kind_source, starting_balance_cents, starting_balance_date) VALUES ($1, $2, 'inferred', $3, $4::date) RETURNING id`,
                [name, kind, anchor.startingBalanceCents, anchor.startingBalanceDate],
              )
            ).rows[0]!.id;
            account = { id, name, kind };
          }
          // One batch per statement, so this import can be undone as a whole.
          const batch = (await tx.query<{ id: number }>('INSERT INTO import_batches (account_id, file_name) VALUES ($1, $2) RETURNING id', [account.id, fileName ?? null])).rows[0]!.id;
          for (const row of sorted.fresh) {
            const { rows } = await tx.query<{ id: number }>(
              `INSERT INTO transactions (account_id, date, description, amount_cents, source, import_hash, import_batch_id)
               VALUES ($1, $2::date, $3, $4, 'import', $5, $6) ON CONFLICT DO NOTHING RETURNING id`,
              [account.id, row.date, row.description, row.amountCents, hashOf(row), batch],
            );
            if (rows[0]) {
              imported += 1;
              fresh.push(row.description);
              added.push(rows[0].id);
            }
          }
          await applyAmountRules(tx, added);
          if (imported === 0) await tx.query('DELETE FROM import_batches WHERE id = $1', [batch]);
        });
        result.accounts.push({
          accountId: account.id!,
          accountName: account.name,
          imported,
          duplicates: sorted.duplicates + (sorted.fresh.length - imported),
          ...(create && { created: true }),
        });
      }
      // New kinds of transactions get categorized the way a sync's do — capped, in the background, never failing the import.
      if (fresh.length > 0 && afterImport && (await afterImport.willRun())) {
        result.categorizing = true;
        void afterImport.run(fresh).catch(() => undefined);
      }
      return result;
    },

    /** Every import still in the data, newest first: which account, which file, how many rows, what dates. */
    async batches(): Promise<ImportBatch[]> {
      const { rows } = await db.query<Record<string, unknown>>(
        `SELECT b.id, b.account_id, a.name AS account_name, b.file_name, to_char(b.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
                count(t.id)::integer AS count, min(t.date)::text AS first_date, max(t.date)::text AS last_date, coalesce(sum(t.amount_cents), 0)::text AS net_cents
         FROM import_batches b JOIN accounts a ON a.id = b.account_id JOIN transactions t ON t.import_batch_id = b.id
         GROUP BY b.id, a.name ORDER BY b.created_at DESC, b.id DESC`,
      );
      return rows.map((row) => ({
        id: row.id as number,
        accountId: row.account_id as number,
        accountName: row.account_name as string,
        ...(row.file_name ? { fileName: row.file_name as string } : {}),
        createdAt: row.created_at as string,
        count: row.count as number,
        firstDate: row.first_date as string,
        lastDate: row.last_date as string,
        netCents: Number(row.net_cents),
      }));
    },

    /** Undoes imports: their rows go with them (and anything hanging off those rows). */
    async removeBatches(ids: number[]): Promise<{ removed: number }> {
      return db.transaction(async (tx) => {
        const { rows } = await tx.query<{ n: number }>('SELECT count(*)::integer AS n FROM transactions WHERE import_batch_id = ANY($1::integer[])', [ids]);
        await tx.query('DELETE FROM import_batches WHERE id = ANY($1::integer[])', [ids]);
        return { removed: rows[0]?.n ?? 0 };
      });
    },
  };
}
