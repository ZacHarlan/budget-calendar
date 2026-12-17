import type { AiCorrectionResult, AiPromptTexts, AiReport, AiReportPayload, AiStatus, AiUsage, ISODate } from '../../src/types';
import type { Db } from '../db/client';
import { computeAggregates, type CategorizedTransaction } from './aggregates';
import { CATEGORIES, UNCATEGORIZED } from './categories';
import { categorizeUnseen, type CategorizeOutcome } from './categorizeUnseen';
import { AiError, type AiClient } from './client';
import { descriptionKey, descriptionKeySql } from './descriptionKey';
import { writeNarrative } from './insights';
import type { AiProvider } from './models';

/**
 * Runs an AI report in the background and stores it:
 *   1. classify description shapes the cache has never seen (the only step
 *      whose cost grows with new data — known shapes are never re-sent);
 *   2. compute every number deterministically in code;
 *   3. ask the model to interpret those numbers.
 * The user's own transactions.category always beats the model's.
 */

interface ReportDeps {
  db: Db;
  /** The AI service (Settings › AI); unconfigured until it has a key. Re-read per run, so a change applies without a restart. */
  /** The model in effect and a client for it (see models.ts). */
  ai: AiProvider;
  now?: () => number;
}

interface TxRow {
  id: number;
  date: ISODate;
  description: string;
  amount_cents: string | number;
  category: string | null;
}

const REPORT_COLUMNS = `id, account_ids, status, progress, model, payload, usage, error,
  period_start::text AS period_start, period_end::text AS period_end,
  to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS started_at,
  to_char(finished_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS finished_at`;

function toReport(row: Record<string, unknown>): AiReport {
  return {
    id: row.id as number,
    ...(row.account_ids ? { accountIds: row.account_ids as number[] } : {}),
    status: row.status as AiReport['status'],
    startedAt: row.started_at as string,
    periodStart: row.period_start as string,
    periodEnd: row.period_end as string,
    model: row.model as string,
    ...(row.progress ? { progress: row.progress as string } : {}),
    ...(row.finished_at ? { finishedAt: row.finished_at as string } : {}),
    ...(row.payload ? { payload: row.payload as AiReportPayload } : {}),
    ...(row.usage ? { usage: row.usage as AiUsage } : {}),
    ...(row.error ? { error: row.error as string } : {}),
  };
}

/** The accounts a report covers, as stored: ids ascending, each once; null for all of them. */
const accountSet = (accountIds?: number[]): number[] | null => (accountIds && accountIds.length > 0 ? [...new Set(accountIds)].sort((a, b) => a - b) : null);

export type ReportService = ReturnType<typeof createReportService>;

/**
 * Two batches at most per sync — enough for any normal day's new shapes.
 * Each batch is one request, plus at most one corrective retry when the
 * model's answer does not validate: four billed requests at the very most.
 */
const AUTO_MAX_SHAPES = 240;
/** After a failed attempt, syncs leave the model alone this long (it is paid for, and failing again is likely). */
const AUTO_BACKOFF_MS = 60 * 60_000;

export type AutoCategorizeOutcome =
  | ({ status: 'ok' } & Omit<CategorizeOutcome, 'failure'>)
  | { status: 'skipped'; reason: 'not-configured' | 'backing-off' }
  | { status: 'error'; message: string; newlyCategorized: number; usage: AiUsage };

const NO_USAGE: AiUsage = { inputTokens: 0, outputTokens: 0, requests: 0 };

export function createReportService({ db, ai: provider, now = Date.now }: ReportDeps) {
  let autoBackoffUntil = 0;
  let running: Promise<void> | null = null;

  /**
   * Categorizing is serialized: a report run and a sync arriving together
   * must not both pay to ask about the same new shapes. Whoever goes second
   * re-reads what is known and finds nothing left to ask.
   */
  let categorizeChain: Promise<unknown> = Promise.resolve();
  const serializedCategorize = <T>(work: () => Promise<T>): Promise<T> => {
    const run = categorizeChain.then(work);
    categorizeChain = run.catch(() => undefined);
    return run;
  };

  const loadCategories = async (): Promise<Map<string, { merchant: string; category: string; confidence: number }>> => {
    const { rows } = await db.query<{ description_key: string; merchant: string; category: string; confidence: number }>(
      'SELECT description_key, merchant, category, confidence FROM ai_description_categories',
    );
    return new Map(rows.map((row) => [row.description_key, { merchant: row.merchant, category: row.category, confidence: Number(row.confidence) }]));
  };

  /** A period's rows: every account's, or those of the accounts given. */
  const loadPeriod = async (periodStart: ISODate, periodEnd: ISODate, accountIds?: number[]): Promise<TxRow[]> =>
    (
      await db.query<TxRow>(
        `SELECT id, date::text AS date, description, amount_cents, category FROM transactions
         WHERE date BETWEEN $1::date AND $2::date AND ($3::integer[] IS NULL OR account_id = ANY($3::integer[])) ORDER BY date, id`,
        [periodStart, periodEnd, accountSet(accountIds)],
      )
    ).rows;

  /** The one place a row gets its merchant and effective category (the user's beats the model's). */
  const categorize = (rows: TxRow[], known: Awaited<ReturnType<typeof loadCategories>>): CategorizedTransaction[] =>
    rows.map((row) => {
      const learned = known.get(descriptionKey(row.description));
      return {
        date: row.date,
        amountCents: Number(row.amount_cents),
        merchant: learned?.merchant ?? row.description.slice(0, 60),
        category: row.category?.trim() || learned?.category || UNCATEGORIZED,
      };
    });

  async function execute(reportId: number, ai: AiClient, prompts: AiPromptTexts, periodStart: ISODate, periodEnd: ISODate, accountIds?: number[]): Promise<void> {
    const setProgress = (progress: string) => db.query('UPDATE ai_reports SET progress = $2 WHERE id = $1', [reportId, progress]);
    const usage: AiUsage = { inputTokens: 0, outputTokens: 0, requests: 0 };
    const add = (more: AiUsage) => {
      usage.inputTokens += more.inputTokens;
      usage.outputTokens += more.outputTokens;
      usage.requests += more.requests;
    };

    const rows = await loadPeriod(periodStart, periodEnd, accountIds);
    if (rows.length === 0) throw new AiError('no-data', 'There are no transactions in that period to analyze.');

    // 1. Classify only the description shapes the cache has never seen.
    await setProgress('Checking for new kinds of transactions…');
    const categorized = await serializedCategorize(() =>
      categorizeUnseen(db, ai, rows, { onProgress: (done, total) => void setProgress(`Categorizing transactions… ${done}/${total}`), instructions: prompts.categorize }),
    );
    add(categorized.usage);
    // What was learned before a failure is kept (and not paid for again); the report itself cannot go on.
    if (categorized.failure) throw categorized.failure;
    autoBackoffUntil = 0; // the model answers again: syncs may use it straight away
    const known = await loadCategories();

    // 2. Every number in the report is computed here, not by the model.
    await setProgress('Crunching the numbers…');
    const aggregates = computeAggregates(categorize(rows, known), periodStart, periodEnd);

    // 3. The model interprets them.
    await setProgress('Writing the analysis…');
    const { narrative, usage: narrativeUsage } = await writeNarrative(ai, aggregates, prompts.insights);
    add(narrativeUsage);

    const payload: AiReportPayload = { aggregates, narrative, newlyCategorized: categorized.newlyCategorized };
    await db.query(
      `UPDATE ai_reports SET status = 'ok', progress = NULL, finished_at = now(), payload = $2::text::jsonb, usage = $3::text::jsonb WHERE id = $1`,
      [reportId, JSON.stringify(payload), JSON.stringify(usage)],
    );
  }

  return {
    async status(): Promise<AiStatus> {
      const { rows } = await db.query<{ at: string | null }>(
        `SELECT to_char(max(updated_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at FROM ai_description_categories WHERE corrected_by_user`,
      );
      return { ...(await provider.describe()), categories: [...CATEGORIES], ...(rows[0]?.at ? { lastCorrectionAt: rows[0].at } : {}) };
    },

    /**
     * The user says the model got one kind of transaction wrong. The fix is
     * keyed by the description SHAPE, so it covers every matching transaction
     * — past and future — and the model can never overwrite it. Rows that had
     * the OLD AI category written onto them (Apply categories) follow along;
     * a category the user chose themselves is never touched.
     *
     * `sameAmount`: only transactions of exactly this one's amount — when one
     * kind of bank text covers two things (a card app's fee and the money
     * loaded onto the card). That amount then keeps its own category, whatever
     * the kind's says, until corrected again from a row of that amount.
     */
    async correct(transactionId: number, merchant: string, category: string, options: { sameAmount?: boolean } = {}): Promise<AiCorrectionResult> {
      const found = await db.query<{ description: string; amount_cents: string }>('SELECT description, amount_cents FROM transactions WHERE id = $1', [transactionId]);
      if (!found.rows[0]) throw new AiError('not-found', 'That transaction no longer exists.');
      const key = descriptionKey(found.rows[0].description);
      const amount = Number(found.rows[0].amount_cents);
      const sameKey = `${descriptionKeySql('description')} = $1`;
      // A row of an amount with its own rule (category_amount_rules) follows that rule, not the kind.
      const noAmountRule = 'NOT EXISTS (SELECT 1 FROM category_amount_rules r WHERE r.description_key = $1 AND r.amount_cents = transactions.amount_cents)';

      if (options.sameAmount) {
        // Only this amount of this kind: its own rule, written onto its rows (server/ai/amountRules.ts). Rows
        // still carrying what the AI or an earlier rule put there follow; a category the user chose stays.
        return db.transaction(async (tx) => {
          const before = await tx.query<{ category: string }>(
            `SELECT category FROM ai_description_categories WHERE description_key = $1
             UNION ALL SELECT category FROM category_amount_rules WHERE description_key = $1 AND amount_cents = $2`,
            [key, amount],
          );
          await tx.query(
            `INSERT INTO category_amount_rules (description_key, amount_cents, category) VALUES ($1, $2, $3)
             ON CONFLICT (description_key, amount_cents) DO UPDATE SET category = EXCLUDED.category, updated_at = now()`,
            [key, amount, category],
          );
          const matching = await tx.query<{ n: number }>(`SELECT count(*)::integer AS n FROM transactions WHERE ${sameKey} AND amount_cents = $2`, [key, amount]);
          const updated = await tx.query(
            `UPDATE transactions SET category = $3 WHERE ${sameKey} AND amount_cents = $2
               AND (category IS NULL OR btrim(category) = '' OR category = ANY($4::text[])) RETURNING id`,
            [key, amount, category, before.rows.map((row) => row.category)],
          );
          return { matchingTransactions: matching.rows[0]!.n, updatedTransactions: updated.rows.length };
        });
      }

      return db.transaction(async (tx) => {
        const previous = await tx.query<{ category: string }>('SELECT category FROM ai_description_categories WHERE description_key = $1', [key]);
        // Corrected from a row whose amount had its own rule: that amount goes back to following the kind.
        const folded = await tx.query<{ category: string }>('DELETE FROM category_amount_rules WHERE description_key = $1 AND amount_cents = $2 RETURNING category', [key, amount]);
        await tx.query(
          `INSERT INTO ai_description_categories (description_key, merchant, category, confidence, model, corrected_by_user, updated_at)
           VALUES ($1, $2, $3, 1, 'user', true, now())
           ON CONFLICT (description_key) DO UPDATE
             SET merchant = EXCLUDED.merchant, category = EXCLUDED.category, confidence = 1, corrected_by_user = true, updated_at = now()`,
          [key, merchant, category],
        );
        const matching = await tx.query<{ n: number }>(`SELECT count(*)::integer AS n FROM transactions WHERE ${sameKey} AND ${noAmountRule}`, [key]);
        // Rows that had the old AI category (or the folded rule's) written onto them follow the fix.
        const old = [...previous.rows, ...folded.rows].map((row) => row.category);
        const updated =
          old.length > 0
            ? await tx.query(`UPDATE transactions SET category = $2 WHERE ${sameKey} AND category = ANY($3::text[]) AND ${noAmountRule} RETURNING id`, [key, category, old])
            : { rows: [] };
        return { matchingTransactions: matching.rows[0]!.n, updatedTransactions: updated.rows.length };
      });
    },

    /** A run that was in flight when the server stopped can never finish. */
    async failInterruptedRuns(): Promise<void> {
      await db.query(`UPDATE ai_reports SET status = 'error', finished_at = now(), error = 'The server restarted during this run.' WHERE status = 'running'`);
    },

    async latest(): Promise<AiReport | null> {
      const { rows } = await db.query(`SELECT ${REPORT_COLUMNS} FROM ai_reports ORDER BY id DESC LIMIT 1`);
      return rows[0] ? toReport(rows[0]) : null;
    },

    /**
     * The numbers for any period, live and free: computed from the database
     * with the categories already learned. Never calls the model, so the page
     * can re-filter instantly; shapes never classified show as Uncategorized.
     */
    async aggregatesFor(periodStart: ISODate, periodEnd: ISODate, accountIds?: number[]) {
      return computeAggregates(categorize(await loadPeriod(periodStart, periodEnd, accountIds), await loadCategories()), periodStart, periodEnd);
    },

    /**
     * The most recent finished report. With a period: the latest write-up
     * that starts on the same day and does not reach past it (so this month's
     * analysis from a few days ago still applies to this month).
     */
    async latestCompleted(period?: { periodStart: ISODate; periodEnd: ISODate; accountIds?: number[] }): Promise<AiReport | null> {
      // A write-up belongs to what it was written about: exactly those accounts, or all of them (account_ids NULL).
      const { rows } = period
        ? await db.query(
            `SELECT ${REPORT_COLUMNS} FROM ai_reports WHERE status = 'ok' AND period_start = $1::date AND period_end <= $2::date
               AND account_ids IS NOT DISTINCT FROM $3::integer[] ORDER BY id DESC LIMIT 1`,
            [period.periodStart, period.periodEnd, accountSet(period.accountIds)],
          )
        : await db.query(`SELECT ${REPORT_COLUMNS} FROM ai_reports WHERE status = 'ok' ORDER BY id DESC LIMIT 1`);
      return rows[0] ? toReport(rows[0]) : null;
    },

    async start(periodStart: ISODate, periodEnd: ISODate, accountIds?: number[]): Promise<AiReport> {
      const { client: ai, prompts } = await provider.job();
      if (!ai) throw new AiError('not-configured', provider.notConnected);
      if (running) throw new AiError('busy', 'An analysis is already running.');

      const { rows } = await db.query(
        `INSERT INTO ai_reports (status, progress, period_start, period_end, model, account_ids)
         VALUES ('running', 'Starting…', $1::date, $2::date, $3, $4::integer[]) RETURNING ${REPORT_COLUMNS}`,
        [periodStart, periodEnd, ai.model, accountSet(accountIds)],
      );
      const report = toReport(rows[0]!);

      running = execute(report.id, ai, prompts, periodStart, periodEnd, accountIds)
        .catch(async (error: unknown) => {
          // AiError messages are written for the user; anything else is not trusted to be safe to show.
          const message =
            error instanceof AiError
              ? // The same client reads receipts and categorizes, so only a report's own message suggests a shorter period.
                error.code === 'too-long'
                ? 'The AI’s answer was cut off before it finished. Try a shorter period.'
                : error.message
              : 'The analysis hit an unexpected error. Try again.';
          if (!(error instanceof AiError)) console.error('[ai] report failed:', error instanceof Error ? error.stack : error);
          await db.query(`UPDATE ai_reports SET status = 'error', progress = NULL, finished_at = now(), error = $2 WHERE id = $1`, [report.id, message]);
        })
        .finally(() => {
          running = null;
        });
      return report;
    },

    /**
     * Categorizes shapes that arrived with a sync, so reports, search and
     * the forecast never wait on a manual run. Bounded (see AUTO_MAX_SHAPES):
     * `fresh` — the descriptions the sync just brought in — are asked about
     * first; after a failure, syncs leave the model alone for an hour. Never
     * throws: a sync must not fail because the model did.
     */
    async autoCategorize(fresh: string[] = []): Promise<AutoCategorizeOutcome> {
      const { client: ai, prompts } = await provider.job();
      if (!ai) return { status: 'skipped', reason: 'not-configured' };
      if (now() < autoBackoffUntil) return { status: 'skipped', reason: 'backing-off' };
      const failed = (error: unknown, outcome?: CategorizeOutcome): AutoCategorizeOutcome => {
        autoBackoffUntil = now() + AUTO_BACKOFF_MS;
        return {
          status: 'error',
          message: error instanceof AiError ? error.message : 'The model could not be reached.',
          newlyCategorized: outcome?.newlyCategorized ?? 0,
          usage: outcome?.usage ?? NO_USAGE,
        };
      };
      try {
        // Only rows whose shape is not known yet: no need to read the whole history every sync.
        const { rows } = await db.query<{ description: string; amount_cents: string }>(
          `SELECT t.description, t.amount_cents FROM transactions t
           WHERE NOT EXISTS (SELECT 1 FROM ai_description_categories c WHERE c.description_key = ${descriptionKeySql('t.description')})`,
        );
        const outcome = await serializedCategorize(() => categorizeUnseen(db, ai, rows, { maxShapes: AUTO_MAX_SHAPES, priority: fresh, instructions: prompts.categorize }));
        if (outcome.failure) return failed(outcome.failure, outcome);
        autoBackoffUntil = 0;
        const { failure: _none, ...ok } = outcome;
        return { status: 'ok', ...ok };
      } catch (error) {
        return failed(error);
      }
    },

    /** Whether categorizing after a sync would call the model right now (configured, not backing off). */
    canAutoCategorize(): boolean {
      return provider.configured() && now() >= autoBackoffUntil;
    },

    /** Forgets a failed attempt's back-off (a successful categorize does this too; tests start clean with it). */
    clearAutoCategorizeBackoff(): void {
      autoBackoffUntil = 0;
    },

    /** Test/shutdown hook: resolves when the in-flight run (if any) has settled. */
    whenIdle: (): Promise<void> => running ?? Promise.resolve(),

    /**
     * Writes the model's category onto transactions the user has NOT
     * categorized (never overwrites), skipping low-confidence guesses.
     */
    async applyCategories(minConfidence = 0.6): Promise<{ updated: number }> {
      const known = await loadCategories();
      const { rows } = await db.query<{ id: number; description: string }>(
        `SELECT id, description FROM transactions WHERE category IS NULL OR btrim(category) = ''`,
      );
      const idsByCategory = new Map<string, number[]>();
      for (const row of rows) {
        const learned = known.get(descriptionKey(row.description));
        if (!learned || learned.confidence < minConfidence) continue;
        idsByCategory.set(learned.category, [...(idsByCategory.get(learned.category) ?? []), row.id]);
      }
      let updated = 0;
      await db.transaction(async (tx) => {
        for (const [category, ids] of idsByCategory) {
          const result = await tx.query(
            `UPDATE transactions SET category = $1 WHERE id = ANY($2::int[]) AND (category IS NULL OR btrim(category) = '') RETURNING id`,
            [category, ids],
          );
          updated += result.rows.length;
        }
      });
      return { updated };
    },
  };
}
