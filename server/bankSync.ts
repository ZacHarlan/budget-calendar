import type { Db } from './db/client';
import type { Repos } from './repos';
import type {
  SimplefinAccountSet,
  SimplefinLinkChoice,
  SimplefinPreview,
  SimplefinStatus,
  SimplefinSyncResult,
  SimplefinSyncRun,
} from '../src/types';
import { parseEnv } from './envFile';
import { ACCESS_URL_KEY, connectSimplefin, disconnectSimplefin, fetchAccountSet, SETUP_TOKEN_KEY, SimplefinError } from './simplefin';
import { defaultSimplefinChoices, previewSimplefin, simplefinWarnings, syncSimplefinAccounts } from './simplefinSync';
import { existsSync, readFileSync } from 'node:fs';

/**
 * Orchestrates bank sync for both entry points:
 *  - the modal: `fetchPreview()` (ONE SimpleFIN request, account set cached
 *    in memory) → user picks targets → `syncFetched(choices)` (no request);
 *  - the scheduler: `syncLinkedAccounts()` (one request, no new accounts).
 * SimpleFIN allows ~24 requests/day, so nothing here fetches implicitly.
 *
 * What a sync brought in is categorized afterwards (`afterImport`). From the
 * modal that happens in the background — the person is not kept waiting on
 * the model; `status().categorizing` says when it is done, and the outcome
 * is added to the run's log. The scheduler waits for it, so the morning
 * email is built on categorized data.
 */

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** What happened when newly synced transactions were categorized, for the run log and the modal. */
export interface AfterImportOutcome {
  /** Short, credential-free, shown to the user. */
  note: string;
  categorized: number;
}

/** What runs after a sync that imported anything (categorizing the new rows). */
export interface AfterImport {
  /** Whether it will do anything (switched on, possible right now) — so the sync never claims work it won't do. */
  willRun: () => Promise<boolean>;
  /** Given the new rows' descriptions. Must not throw. */
  run: (fresh: string[]) => Promise<AfterImportOutcome | null>;
}

interface BankSyncDeps {
  afterImport?: AfterImport;
  db: Db;
  repos: Repos;
  envPath: string;
  fetchImpl?: FetchLike;
  now?: () => number;
}

/** A fetched account set is only offered for syncing this long. */
const FETCH_TTL_MS = 30 * 60_000;
/** Window the scheduled job asks for (daily runs only need recent days). */
const SCHEDULED_WINDOW_DAYS = 14;

export type BankSync = ReturnType<typeof createBankSync>;

export function createBankSync({ db, repos, envPath, fetchImpl, now = Date.now, afterImport }: BankSyncDeps) {
  const followUp = async (fresh: string[]): Promise<AfterImportOutcome | null> => {
    if (fresh.length === 0 || !afterImport) return null;
    try {
      return await afterImport.run(fresh);
    } catch {
      return { note: 'Categorizing the new transactions failed; it will be retried on the next sync.', categorized: 0 };
    }
  };

  /** Categorizing still running after a manual sync (at most one chain). */
  let background: Promise<void> | null = null;
  /** Linked-account syncs running now (scheduled, or the desktop app's Sync now): their categorizing is paid for. */
  const linkedRuns = new Set<Promise<unknown>>();

  let fetched: { set: SimplefinAccountSet; at: number } | null = null;

  /**
   * Runs one sync and records it. `bankWarnings` — what the bank itself said
   * (set.errors / errlist), apart from the run's own notes — is kept in its
   * own column so the app can show it on screen (server/attention.ts).
   */
  async function recordRun<T extends { imported: number; message?: string; bankWarnings: string[] }>(
    trigger: SimplefinSyncRun['trigger'],
    work: () => Promise<T>,
  ): Promise<{ outcome: T; runId: number }> {
    const { rows } = await db.query<{ id: number }>(
      `INSERT INTO simplefin_sync_runs (trigger, status) VALUES ($1, 'running') RETURNING id`,
      [trigger],
    );
    const runId = rows[0]!.id;
    const finish = (status: string, imported: number, message?: string, bankWarnings: string[] = []) =>
      db.query(
        'UPDATE simplefin_sync_runs SET finished_at = now(), status = $2, imported = $3, message = $4, bank_warnings = $5::text[] WHERE id = $1',
        [runId, status, imported, message ?? null, bankWarnings],
      );
    try {
      const outcome = await work();
      await finish('ok', outcome.imported, outcome.message, outcome.bankWarnings);
      return { outcome, runId };
    } catch (error) {
      // SimplefinError messages are credential-free by construction; anything else is not trusted.
      await finish('error', 0, error instanceof SimplefinError ? error.message : 'The bank sync didn’t finish. Try Sync bank again in a few minutes.');
      throw error;
    }
  }

  /** Adds a note to a finished run's log line. */
  const appendToRun = (runId: number, note: string) =>
    db.query(`UPDATE simplefin_sync_runs SET message = left(concat_ws(' | ', message, $2::text), 1000) WHERE id = $1`, [runId, note]);

  const totalImported = (result: SimplefinSyncResult) => result.accounts.reduce((sum, a) => sum + a.imported, 0);

  /** One linked-account sync (the scheduler, or the desktop app's Sync now): never creates or re-links. */
  async function runLinked(trigger: SimplefinSyncRun['trigger']): Promise<{ imported: number; message?: string }> {
    const { outcome } = await recordRun(trigger, async () => {
      const start = Math.floor(now() / 1000) - SCHEDULED_WINDOW_DAYS * 86_400;
      const query = new URLSearchParams({ 'start-date': String(start) });
      const set = (await fetchAccountSet(envPath, query, fetchImpl)) as SimplefinAccountSet;
      const choices = await defaultSimplefinChoices(repos, set);
      for (const [simplefinId, choice] of Object.entries(choices)) {
        // Unknown accounts wait for the user to decide in the modal — but
        // must not be *remembered* as skipped, so drop them from the set.
        if (choice.kind === 'create') delete choices[simplefinId];
      }
      const linkedSet = { ...set, accounts: set.accounts.filter((a) => choices[a.id] !== undefined) };
      const result = await syncSimplefinAccounts(repos, linkedSet, choices);
      const imported = totalImported(result);
      // Waited for here: the morning email that follows should see the categories.
      const after = await followUp(result.importedDescriptions);
      const message = [...result.warnings, ...(after ? [after.note] : [])].join(' | ').slice(0, 1_000);
      return { imported, message: message || undefined, bankWarnings: simplefinWarnings(set) };
    });
    return outcome;
  }

  return {
    async fetchPreview(query: URLSearchParams): Promise<SimplefinPreview> {
      const set = (await fetchAccountSet(envPath, query, fetchImpl)) as SimplefinAccountSet;
      if (!set || !Array.isArray(set.accounts)) {
        throw new SimplefinError(502, 'bad-response', 'The bank connection sent back something the app couldn’t read. Try again in a few minutes.');
      }
      fetched = { set, at: now() };
      return previewSimplefin(repos, set);
    },

    async syncFetched(choices: Record<string, SimplefinLinkChoice>): Promise<SimplefinSyncResult> {
      if (!fetched || now() - fetched.at > FETCH_TTL_MS) {
        throw new SimplefinError(409, 'fetch-first', 'What the bank sent has expired — click Check bank again.');
      }
      const { set } = fetched;
      const { outcome, runId } = await recordRun('manual', async () => {
        const synced = await syncSimplefinAccounts(repos, set, choices);
        return { ...synced, imported: totalImported(synced), bankWarnings: simplefinWarnings(set) };
      });
      fetched = null;

      // Categorize in the background: the sync is done, and the model can take its time.
      const categorizing = outcome.importedDescriptions.length > 0 && afterImport !== undefined && (await afterImport.willRun().catch(() => false));
      if (categorizing) {
        const previous = background ?? Promise.resolve();
        const run: Promise<void> = previous
          .then(() => followUp(outcome.importedDescriptions))
          .then(async (after) => {
            if (after) await appendToRun(runId, after.note);
          })
          .catch(() => undefined)
          .finally(() => {
            if (background === run) background = null;
          });
        background = run;
      }
      return { accounts: outcome.accounts, warnings: outcome.warnings, ...(categorizing && { categorizing: true }) };
    },

    /** Scheduled path (and the desktop app's Sync now): syncs accounts that are already linked; never creates or re-links. */
    async syncLinkedAccounts(trigger: SimplefinSyncRun['trigger'] = 'scheduled'): Promise<{ imported: number; message?: string }> {
      return this.track(runLinked(trigger));
    },

    /** Work shutting down must wait for (a sync, from its first step): `whenIdle` waits for it. */
    track<T>(work: Promise<T>): Promise<T> {
      linkedRuns.add(work);
      void work.then(
        () => linkedRuns.delete(work),
        () => linkedRuns.delete(work),
      );
      return work;
    },

    async status(): Promise<SimplefinStatus> {
      const env = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
      const { rows } = await db.query<Record<string, unknown>>(
        `SELECT to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS started_at, trigger, status, imported, message
         FROM simplefin_sync_runs ORDER BY id DESC LIMIT 1`,
      );
      const last = rows[0];
      return {
        configured: Boolean(env[ACCESS_URL_KEY] || env[SETUP_TOKEN_KEY]),
        connected: Boolean(env[ACCESS_URL_KEY]),
        categorizing: background !== null,
        ...(last && {
          lastRun: {
            startedAt: last.started_at as string,
            trigger: last.trigger as SimplefinSyncRun['trigger'],
            status: last.status as SimplefinSyncRun['status'],
            imported: Number(last.imported),
            ...(last.message ? { message: last.message as string } : {}),
          },
        }),
      };
    },

    /**
     * The most recent sync that finished (one still running says nothing yet):
     * whether it failed, and what the bank itself said on it. No request to SimpleFIN.
     */
    async lastFinishedRun(): Promise<{ status: 'ok' | 'error'; message?: string; bankWarnings: string[] } | null> {
      const { rows } = await db.query<{ status: 'ok' | 'error'; message: string | null; bank_warnings: string[] | null }>(
        `SELECT status, message, bank_warnings FROM simplefin_sync_runs WHERE status <> 'running' ORDER BY id DESC LIMIT 1`,
      );
      const last = rows[0];
      if (!last) return null;
      return { status: last.status, ...(last.message ? { message: last.message } : {}), bankWarnings: last.bank_warnings ?? [] };
    },

    /** Epoch ms of the most recent run of any kind, or null. */
    async lastRunAt(): Promise<number | null> {
      const { rows } = await db.query<{ at: string | null }>(
        'SELECT (extract(epoch FROM max(started_at)) * 1000)::text AS at FROM simplefin_sync_runs',
      );
      return rows[0]?.at ? Number(rows[0].at) : null;
    },

    /** Settings › Bank: claims the setup token now (one request) and keeps only the access URL. */
    connect: (setupToken: string) => connectSimplefin(envPath, setupToken, fetchImpl),

    /** Settings › Bank: forgets the connection here. */
    disconnect: () => disconnectSimplefin(envPath),

    isConnected(): boolean {
      const env = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
      return Boolean(env[ACCESS_URL_KEY]);
    },

    /** Test/shutdown hook: resolves when background categorizing and any linked-account sync (if any) have finished. */
    async whenIdle(): Promise<void> {
      while (background || linkedRuns.size > 0) {
        if (background) await background;
        await Promise.allSettled([...linkedRuns]);
      }
    },
  };
}
