import type { AlertService } from './alerts/alertService';
import type { BankSync } from './bankSync';
import type { ReceiptService } from './receipts/receiptService';
import type { ShopLocalService } from './shopLocal/shopLocalService';
import type { Repos } from './repos';
import { SimplefinError } from './simplefin';

/**
 * Scheduled jobs: keep linked bank accounts fresh, then send the day's email alerts.
 *
 * The scheduler only *checks* on a timer; whether a sync is due is derived
 * from `simplefin_sync_runs` in Postgres, so restarts never cause a burst
 * of requests against SimpleFIN's ~24/day budget.
 */

interface JobDeps {
  bankSync: BankSync;
  repos: Repos;
  /** Hours between automatic syncs (0 = off) — or how to read it, each check (Settings › Bank can change it any time). */
  autoSyncHours: number | (() => number | Promise<number>);
  now?: () => number;
}

type ScheduledSyncOutcome =
  | { ran: false; reason: 'disabled' | 'not-connected' | 'no-linked-accounts' | 'not-due' }
  | { ran: true; imported: number }
  | { ran: true; error: string };

export async function runScheduledSyncIfDue({
  bankSync,
  repos,
  autoSyncHours,
  now = Date.now,
}: JobDeps): Promise<ScheduledSyncOutcome> {
  const hours = typeof autoSyncHours === 'function' ? await autoSyncHours() : autoSyncHours;
  if (!(hours > 0)) return { ran: false, reason: 'disabled' };
  // Never spend the single-use setup token from a background job.
  if (!bankSync.isConnected()) return { ran: false, reason: 'not-connected' };
  const linked = (await repos.listAccounts()).some((account) => account.simplefinId);
  if (!linked) return { ran: false, reason: 'no-linked-accounts' };

  const lastRunAt = await bankSync.lastRunAt();
  if (lastRunAt !== null && now() - lastRunAt < hours * 3_600_000) return { ran: false, reason: 'not-due' };

  try {
    const { imported } = await bankSync.syncLinkedAccounts();
    return { ran: true, imported };
  } catch (error) {
    // Already recorded in simplefin_sync_runs; the next attempt waits a full interval.
    return { ran: true, error: error instanceof Error ? error.name : 'error' };
  }
}

/** The desktop app's Sync now (menu-bar or tray): the accounts already linked, at once, said in plain words. */
export type SyncNowOutcome = { ok: true; imported: number } | { ok: false; message: string };

export function syncLinkedNow({ bankSync, repos }: Pick<JobDeps, 'bankSync' | 'repos'>): Promise<SyncNowOutcome> {
  // Tracked from its first step, so shutting down waits for it (bankSync.whenIdle).
  return bankSync.track(
    (async (): Promise<SyncNowOutcome> => {
      // Never spends the single-use setup token: connecting is Settings › Bank's.
      if (!bankSync.isConnected()) return { ok: false, message: 'Your bank isn’t connected yet. Connect it in Settings › Bank.' };
      if (!(await repos.listAccounts()).some((account) => account.simplefinId)) {
        return { ok: false, message: 'No bank accounts are linked yet. Use Sync bank in the app to choose them.' };
      }
      try {
        const { imported } = await bankSync.syncLinkedAccounts('manual');
        return { ok: true, imported };
      } catch (error) {
        // Recorded in simplefin_sync_runs; SimpleFIN's own messages are written for people.
        return { ok: false, message: error instanceof SimplefinError ? error.message : 'The sync didn’t work. Try Sync bank in the app.' };
      }
    })(),
  );
}

const CHECK_EVERY_MS = 15 * 60_000;
/** The receipts folder is only listed (free); a picture not seen before is read once. */
const RECEIPTS_EVERY_MS = 5 * 60_000;

/** Sync first, so the morning email is built on the freshest data; then the email. Receipts on their own, more often. */
/** Shop Local's lookups run in the background at this pace (each run is capped, and so is each month). */
const SHOP_LOCAL_EVERY_MS = 30 * 60_000;

export function startJobs(deps: JobDeps & { alerts?: AlertService; receipts?: ReceiptService; shopLocal?: ShopLocalService; backups?: { ensureDaily(): Promise<unknown> } }): () => void {
  // A tick can outlast the interval (a slow bank, a big categorizing run); the next one waits its turn.
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    void (async () => {
      try {
        await runScheduledSyncIfDue(deps).catch(() => undefined);
        await deps.alerts?.runIfDue().catch(() => undefined);
        // Once a day, the automatic backup (cheap to check: it looks at the backups folder).
        await deps.backups?.ensureDaily().catch((error: unknown) => console.error(`[backup] daily backup failed: ${error instanceof Error ? error.message : error}`));
      } finally {
        running = false;
      }
    })();
  };
  const startup = setTimeout(tick, 10_000);
  const interval = setInterval(tick, CHECK_EVERY_MS);
  // Checks are serialized inside the service, so a slow one is never overlapped.
  const checkReceipts = () => void deps.receipts?.scan().catch(() => undefined);
  const receiptsStartup = setTimeout(checkReceipts, 15_000);
  const receiptsInterval = setInterval(checkReceipts, RECEIPTS_EVERY_MS);
  // Off until Settings › Shop Local turns it on; then stores and lookups as due, within the month's cap.
  const shopLocal = () => void deps.shopLocal?.runDue().catch((error: unknown) => console.error(`[shop-local] run failed: ${error instanceof Error ? error.message : error}`));
  const shopLocalStartup = setTimeout(shopLocal, 60_000);
  const shopLocalInterval = setInterval(shopLocal, SHOP_LOCAL_EVERY_MS);

  return () => {
    clearTimeout(startup);
    clearInterval(interval);
    clearTimeout(receiptsStartup);
    clearInterval(receiptsInterval);
    clearTimeout(shopLocalStartup);
    clearInterval(shopLocalInterval);
  };
}
