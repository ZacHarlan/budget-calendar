import type { AlertDigest, AlertRun, AlertRunOutcome, AlertSettings, AlertStatus, Budget, DesktopNotice, ISODate, LocalDeal, UnsavedAlertSettings, WeeklyAssessment } from '../../src/types';
import { buildDigest, DEFAULT_ALERT_SETTINGS, desktopNotice, renderDigestEmail, repeatAfterDays } from '../../src/services/alerts';
import { budgetEmailReasons, budgetHistory, renderBudgetEmail } from '../../src/services/budgets';
import { addDaysISO, toISODate } from '../../src/services/dateUtils';
import type { Db } from '../db/client';
import type { Repos } from '../repos';
import { type Gmail, GmailError } from './gmail';
import { calOf } from '../../src/services/cal';
import { cancelledFrom } from '../../src/services/subscriptions';

/**
 * The daily email: once a day, from the chosen hour, only when something
 * needs a decision (or on Monday, the summary).
 *
 * At most one scheduled email a day, whatever happens: the run claims the
 * day in the database (a 'sending' row under a unique index) BEFORE it
 * sends, so two runs — or a restart in the middle of a send — can never both
 * send. A failed send turns its row into 'error', which frees the day for a
 * retry an hour later (three attempts at most). Each alert is remembered, so
 * the same warning is not repeated (see repeatAfterDays). Every date and
 * time comes from the service's clock, read once per run.
 *
 * Budgets with their email on get a separate email of their own (see
 * services/budgets): from the same hour, at most one a day per budget, claimed
 * the same way (a 'day|…' row in budget_emails), each reason sent once. A
 * budget email never holds up, or is held up by, the daily one.
 *
 * In the desktop app the same alerts are also shown as ONE notification on
 * the computer (`notify`): once a day from the same hour, with or without
 * email or Gmail, each alert once (a low balance again after a week) —
 * remembered in desktop_notices, apart from what was emailed, and written
 * BEFORE it is shown so a restart never shows it twice. Never the Monday
 * summary, and nothing here changes the email's outcome.
 */

/** A failed send is tried again this much later, at most this many times a day. */
const RETRY_AFTER_MS = 60 * 60_000;
const MAX_ATTEMPTS_PER_DAY = 3;
const DAY_MS = 86_400_000;
/** How far back sent alerts are remembered: longer than any alert stays true. */
const LOG_WINDOW_DAYS = 400;

interface AlertServiceDeps {
  db: Db;
  repos: Repos;
  gmail: Gmail;
  /** The web app's address, for the link in the email. */
  appUrl: string;
  /** This week's AI check-in for the Monday summary (cached per week); null when it can't be had. */
  assess?: (today: ISODate) => Promise<WeeklyAssessment | null>;
  /** Shop Local's coming-up deals for the day (it decides whether to mention any); a failure never holds the email. */
  localDeals?: (today: ISODate) => Promise<LocalDeal[]>;
  /** The desktop app: shows a notification on the computer. Absent anywhere else (a browser, the demo). */
  notify?: (notice: DesktopNotice) => void;
  now?: () => number;
}

export type AlertService = ReturnType<typeof createAlertService>;

export function createAlertService({ db, repos, gmail, appUrl, assess, localDeals, notify, now = Date.now }: AlertServiceDeps) {
  const dateOf = (ms: number): ISODate => toISODate(new Date(ms));
  const seconds = (ms: number) => ms / 1000;

  async function settingsNow(unsaved?: UnsavedAlertSettings) {
    const settings = await repos.getSettings();
    return {
      alerts: { ...DEFAULT_ALERT_SETTINGS, ...(unsaved?.alerts ?? settings.alerts) } as AlertSettings,
      thresholdCents: unsaved?.lowBalanceThresholdCents ?? settings.lowBalanceThresholdCents,
      ignoredKeys: new Set(settings.ignoredRecurring ?? []),
      dismissedFindings: new Set(settings.dismissedSubscriptionFindings ?? []),
      cancelledSubscriptions: cancelledFrom(settings),
      cal: calOf(settings),
    };
  }

  interface DigestOptions {
    skipAlreadySent: boolean;
    forceWeekly?: boolean;
    unsaved?: UnsavedAlertSettings;
    /** The email is really going out (not a preview): the Monday check-in may be written for it. */
    withCheckIn?: boolean;
  }

  /**
   * What goes in the email; with the AI check-in on a Monday summary when it
   * is switched on — written at most once a week (cached), and never holding
   * the email up when it can't be had.
   */
  async function digest(today: ISODate, options: DigestOptions): Promise<{ digest: AlertDigest; recipients: string[] }> {
    const result = await digestWithoutCheckIn(today, options);
    const { weekly } = result.digest;
    if (!weekly || !options.withCheckIn || !assess) return result;
    const { alerts } = await settingsNow(options.unsaved);
    if (!alerts.aiAssessment) return result;
    const assessment = await assess(today).catch(() => null);
    return assessment ? { ...result, digest: { ...result.digest, weekly: { ...weekly, assessment } } } : result;
  }

  async function digestWithoutCheckIn(today: ISODate, options: DigestOptions): Promise<{ digest: AlertDigest; recipients: string[] }> {
    const { alerts: settings, thresholdCents, ignoredKeys, dismissedFindings, cancelledSubscriptions, cal } = await settingsNow(options.unsaved);
    const [accounts, transactions, rules, exceptions, deals] = await Promise.all([
      repos.listAccounts(),
      repos.listTransactionsThrough(addDaysISO(today, 62)),
      repos.listRules(),
      repos.listExceptions(),
      localDeals ? localDeals(today).catch(() => []) : [],
    ]);
    const built = buildDigest({
      accounts,
      transactions,
      rules,
      exceptions,
      today,
      thresholdCents,
      settings,
      ignoredKeys,
      dismissedFindings,
      cancelledSubscriptions,
      forceWeekly: options.forceWeekly,
      localDeals: deals,
      ...(cal.signOff && { signOff: { name: cal.name } }),
    });
    const connected = gmail.status().address;
    const recipients = settings.recipients?.length ? settings.recipients : connected ? [connected] : [];
    if (!options.skipAlreadySent) return { digest: built, recipients };

    const { rows } = await db.query<{ key: string; last_ms: string }>(
      `SELECT key, (extract(epoch FROM max(sent_at)) * 1000)::text AS last_ms FROM alert_log
       WHERE sent_at > to_timestamp($1::double precision) GROUP BY key`,
      [seconds(now() - LOG_WINDOW_DAYS * DAY_MS)],
    );
    const isNews = newsSince(new Map(rows.map((row) => [row.key, Number(row.last_ms)])));
    return {
      recipients,
      digest: {
        alerts: built.alerts.filter((alert) => isNews(alert.key)),
        ...(built.weekly && isNews(built.weekly.key) && { weekly: built.weekly }),
      },
    };
  }

  /** Whether an alert is worth saying again, given when each key was last said. */
  const newsSince = (lastSaid: ReadonlyMap<string, number>) => (key: string) => {
    const saidAt = lastSaid.get(key);
    if (saidAt === undefined) return true;
    const days = repeatAfterDays(key);
    return days !== null && now() - saidAt >= days * DAY_MS;
  };

  /** Takes the day for the scheduled email. Null when it is already taken (by another run, or an interrupted one). */
  async function claimDay(runDate: ISODate, status: 'sending' | 'nothing'): Promise<number | null> {
    const { rows } = await db.query<{ id: number }>(
      `INSERT INTO alert_runs (run_date, trigger, status, alert_count, created_at)
       VALUES ($1::date, 'scheduled', $2, 0, to_timestamp($3::double precision))
       ON CONFLICT DO NOTHING RETURNING id`,
      [runDate, status, seconds(now())],
    );
    return rows[0]?.id ?? null;
  }

  const finish = (runId: number, status: AlertRun['status'], alertCount: number, message?: string) =>
    db.query('UPDATE alert_runs SET status = $2, alert_count = $3, message = $4 WHERE id = $1', [runId, status, alertCount, message ?? null]);

  /** Sends the email for a run already recorded (claimed), and writes the outcome onto it. */
  async function deliver(runId: number, result: { digest: AlertDigest; recipients: string[] }, remember: boolean): Promise<AlertRunOutcome> {
    const { digest: d, recipients } = result;
    const count = d.alerts.length + (d.weekly ? 1 : 0);
    if (recipients.length === 0) {
      await finish(runId, 'error', 0, 'No address to send to.');
      return { ran: true, status: 'error', alertCount: 0, message: 'No address to send to.' };
    }
    try {
      await gmail.send({ to: recipients, ...renderDigestEmail(d, appUrl) });
    } catch (error) {
      // GmailError messages are written for the user; anything else is not trusted to be safe to show.
      const message = error instanceof GmailError ? error.message : 'The email could not be sent.';
      await finish(runId, 'error', 0, message);
      return { ran: true, status: 'error', alertCount: 0, message };
    }
    await finish(runId, 'sent', count);
    // Test emails are not remembered: they must not suppress the real alert tomorrow.
    if (remember) {
      for (const key of [...d.alerts.map((alert) => alert.key), ...(d.weekly ? [d.weekly.key] : [])]) {
        await db.query('INSERT INTO alert_log (key, run_id, sent_at) VALUES ($1, $2, to_timestamp($3::double precision))', [key, runId, seconds(now())]);
      }
    }
    return { ran: true, status: 'sent', alertCount: count };
  }

  async function runOnce(): Promise<AlertRunOutcome> {
    // One reading of the clock: a run that straddles midnight belongs to the day it started.
    const startedAt = now();
    const runDate = dateOf(startedAt);
    const { alerts } = await settingsNow();
    if (!alerts.enabled) return { ran: false, reason: 'disabled' };
    if (!gmail.status().connected) return { ran: false, reason: 'not-connected' };
    if (new Date(startedAt).getHours() < alerts.sendHour) return { ran: false, reason: 'not-yet' };
    const { rows } = await db.query<{ done: boolean; failures: number; last_failure_ms: string | null }>(
      `SELECT bool_or(status <> 'error') AS done, count(*) FILTER (WHERE status = 'error')::integer AS failures,
              (extract(epoch FROM max(created_at) FILTER (WHERE status = 'error')) * 1000)::text AS last_failure_ms
       FROM alert_runs WHERE run_date = $1::date AND trigger = 'scheduled'`,
      [runDate],
    );
    const today = rows[0];
    if (today?.done || (today?.failures ?? 0) >= MAX_ATTEMPTS_PER_DAY) return { ran: false, reason: 'already-ran' };
    if (today?.last_failure_ms && startedAt - Number(today.last_failure_ms) < RETRY_AFTER_MS) return { ran: false, reason: 'retry-later' };

    const result = await digest(runDate, { skipAlreadySent: true, withCheckIn: true });
    if (result.digest.alerts.length === 0 && !result.digest.weekly) {
      return (await claimDay(runDate, 'nothing')) === null ? { ran: false, reason: 'already-ran' } : { ran: true, status: 'nothing', alertCount: 0 };
    }
    const runId = await claimDay(runDate, 'sending');
    if (runId === null) return { ran: false, reason: 'already-ran' };
    return deliver(runId, result, true);
  }

  /** Who a budget's email goes to: its own list, else the connected address. */
  const budgetRecipients = (budget: Budget): string[] => {
    const own = budget.email?.recipients ?? [];
    const connected = gmail.status().address;
    return own.length > 0 ? own : connected ? [connected] : [];
  };

  async function claimBudgetDay(budgetId: string, key: string, at: number): Promise<boolean> {
    const inserted = await db.query(
      `INSERT INTO budget_emails (budget_id, key, status, attempts, updated_at) VALUES ($1, $2, 'sending', 1, to_timestamp($3::double precision))
       ON CONFLICT DO NOTHING RETURNING 1`,
      [budgetId, key, seconds(at)],
    );
    if (inserted.rows.length > 0) return true;
    // A failed send may be tried again an hour later, three times in all.
    const retried = await db.query(
      `UPDATE budget_emails SET status = 'sending', attempts = attempts + 1, updated_at = to_timestamp($3::double precision)
       WHERE budget_id = $1 AND key = $2 AND status = 'error' AND attempts < $4 AND updated_at <= to_timestamp($5::double precision) RETURNING 1`,
      [budgetId, key, seconds(at), MAX_ATTEMPTS_PER_DAY, seconds(at - RETRY_AFTER_MS)],
    );
    return retried.rows.length > 0;
  }

  async function runBudgetsOnce(): Promise<void> {
    const startedAt = now();
    const runDate = dateOf(startedAt);
    const settings = await repos.getSettings();
    const budgets = (settings.budgets ?? []).filter((budget) => budget.email?.enabled);
    const sendHour = { ...DEFAULT_ALERT_SETTINGS, ...settings.alerts }.sendHour;
    if (budgets.length === 0 || !gmail.status().connected || new Date(startedAt).getHours() < sendHour) return;
    const transactions = await repos.listTransactionsThrough(runDate);
    for (const budget of budgets) {
      const [previous, status] = budgetHistory(budget, transactions, runDate, 2);
      const { rows } = await db.query<{ key: string }>(`SELECT key FROM budget_emails WHERE budget_id = $1 AND status = 'sent'`, [budget.id]);
      const sent = new Set(rows.map((row) => row.key));
      const reasons = budgetEmailReasons(status!, runDate).filter((reason) => !sent.has(reason));
      const recipients = budgetRecipients(budget);
      if (reasons.length === 0 || recipients.length === 0) continue;
      const day = `day|${runDate}`;
      if (!(await claimBudgetDay(budget.id, day, startedAt))) continue;
      try {
        await gmail.send({ to: recipients, ...renderBudgetEmail(budget, status!, previous, appUrl) });
      } catch {
        await db.query(`UPDATE budget_emails SET status = 'error' WHERE budget_id = $1 AND key = $2`, [budget.id, day]);
        continue;
      }
      for (const key of [day, ...reasons]) {
        await db.query(
          `INSERT INTO budget_emails (budget_id, key, status, attempts, updated_at) VALUES ($1, $2, 'sent', 1, to_timestamp($3::double precision))
           ON CONFLICT (budget_id, key) DO UPDATE SET status = 'sent', updated_at = EXCLUDED.updated_at`,
          [budget.id, key, seconds(now())],
        );
      }
    }
  }

  /** The day's notification on the computer (the desktop app): see the header. */
  async function runNoticeOnce(): Promise<void> {
    if (!notify) return;
    const startedAt = now();
    const runDate = dateOf(startedAt);
    const { alerts } = await settingsNow();
    if (alerts.notifications === false || new Date(startedAt).getHours() < alerts.sendHour) return;
    const day = `day|${runDate}`;
    const { rows } = await db.query<{ key: string; last_ms: string }>(
      `SELECT key, (extract(epoch FROM max(shown_at)) * 1000)::text AS last_ms FROM desktop_notices
       WHERE shown_at > to_timestamp($1::double precision) GROUP BY key`,
      [seconds(startedAt - LOG_WINDOW_DAYS * DAY_MS)],
    );
    const lastShown = new Map(rows.map((row) => [row.key, Number(row.last_ms)]));
    if (lastShown.has(day)) return;
    const isNews = newsSince(lastShown);
    const fresh = (await digestWithoutCheckIn(runDate, { skipAlreadySent: false })).digest.alerts.filter((alert) => isNews(alert.key));
    // Remembered first: a notification can't be taken back, so it is never shown twice.
    for (const key of [day, ...fresh.map((alert) => alert.key)]) {
      await db.query('INSERT INTO desktop_notices (key, shown_at) VALUES ($1, to_timestamp($2::double precision))', [key, seconds(startedAt)]);
    }
    const notice = desktopNotice(fresh);
    if (notice) notify(notice);
  }

  let runChain: Promise<unknown> = Promise.resolve();

  return {
    /** The scheduler's entry point. Runs are serialized as well as claimed. */
    runIfDue(): Promise<AlertRunOutcome> {
      // The budget emails go after the daily one, and nothing they do changes its outcome.
      const run = runChain.then(runOnce).then(async (outcome) => {
        await runBudgetsOnce().catch(() => undefined);
        await runNoticeOnce().catch((error: unknown) => console.warn(`[alerts] the notification failed: ${error instanceof Error ? error.message : String(error)}`));
        return outcome;
      });
      runChain = run.catch(() => undefined);
      return run;
    },

    /**
     * Sends today's email now, whatever was already sent, with the weekly
     * summary included — from the settings on screen when given (nothing is
     * saved), else the saved ones.
     */
    async sendTest(unsaved?: UnsavedAlertSettings): Promise<AlertRunOutcome> {
      if (!gmail.status().connected) throw new GmailError('not-connected', 'Gmail is not connected. Connect it first.');
      const runDate = dateOf(now());
      const result = await digest(runDate, { skipAlreadySent: false, forceWeekly: true, unsaved, withCheckIn: true });
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO alert_runs (run_date, trigger, status, alert_count, created_at)
         VALUES ($1::date, 'test', 'sending', 0, to_timestamp($2::double precision)) RETURNING id`,
        [runDate, seconds(now())],
      );
      return deliver(rows[0]!.id, result, false);
    },

    /** One budget's email, now, as it stands — on explicit user action; not remembered, so it never stands in for a real one. */
    async sendBudgetTest(budgetId: string): Promise<AlertRunOutcome> {
      if (!gmail.status().connected) throw new GmailError('not-connected', 'Gmail is not connected. Connect it first.');
      const budget = (await repos.getSettings()).budgets?.find((candidate) => candidate.id === budgetId);
      if (!budget) return { ran: true, status: 'error', alertCount: 0, message: 'That budget no longer exists.' };
      const runDate = dateOf(now());
      const [previous, status] = budgetHistory(budget, await repos.listTransactionsThrough(runDate), runDate, 2);
      try {
        await gmail.send({ to: budgetRecipients(budget), ...renderBudgetEmail(budget, status!, previous, appUrl) });
      } catch (error) {
        return { ran: true, status: 'error', alertCount: 0, message: error instanceof GmailError ? error.message : 'The email could not be sent.' };
      }
      return { ran: true, status: 'sent', alertCount: 1 };
    },

    /** What today's email would say, without sending it. */
    async preview(): Promise<AlertDigest> {
      return (await digest(dateOf(now()), { skipAlreadySent: false, forceWeekly: true })).digest;
    },

    async status(): Promise<AlertStatus> {
      const { rows } = await db.query<Record<string, unknown>>(
        `SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at, trigger, status, alert_count, message
         FROM alert_runs ORDER BY id DESC LIMIT 1`,
      );
      const last = rows[0];
      return {
        gmail: gmail.status(),
        ...(last && {
          lastRun: {
            createdAt: last.created_at as string,
            trigger: last.trigger as AlertRun['trigger'],
            status: last.status as AlertRun['status'],
            alertCount: Number(last.alert_count),
            ...(last.message ? { message: last.message as string } : {}),
          },
        }),
      };
    },
  };
}
