import { calOf } from '../../src/services/cal';
import { type Celebration, calCelebrations, calGreeting } from '../../src/services/calGreeting';
import { cancelledSeries } from '../../src/services/cancellations';
import { addDaysISO, todayISO } from '../../src/services/dateUtils';
import type { ISODate } from '../../src/types';
import type { Db } from '../db/client';
import type { Repos } from '../repos';

/**
 * Cal around the app, on the server (src/services/calGreeting.ts does the
 * thinking): the calendar's greeting — chosen once a day and kept, so it
 * changes only with the day — and the next celebration not yet shown. Both
 * are kept in their own `settings` rows ('cal-day', 'cal-celebrated'), so a
 * whole-object settings save can never bring a seen celebration back. No
 * model, ever.
 */
const DAY_KEY = 'cal-day';
const SEEN_KEY = 'cal-celebrated';

export type CalToday = ReturnType<typeof createCalToday>;

export function createCalToday({ db, repos, today = todayISO }: { db: Db; repos: Repos; today?: () => ISODate }) {
  const row = async <T>(key: string): Promise<T | undefined> => (await db.query<{ value: T }>('SELECT value FROM settings WHERE key = $1', [key])).rows[0]?.value;
  const put = (key: string, value: unknown) =>
    db.query(`INSERT INTO settings (key, value) VALUES ($1, $2::text::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(value)]);

  return {
    /** Today's greeting and celebration; `around` false (Settings) means Cal stays in the chat — nothing to show. */
    async get(): Promise<{ around: boolean; greeting?: string; celebration?: Celebration }> {
      const day = today();
      const settings = await repos.getSettings();
      if (!calOf(settings).around) return { around: false };
      const [accounts, transactions, rules, exceptions, kept, seen, synced] = await Promise.all([
        repos.listAccounts(),
        repos.listTransactionsThrough(addDaysISO(day, 62)),
        repos.listRules(),
        repos.listExceptions(),
        row<{ date: ISODate; text: string }>(DAY_KEY),
        row<string[]>(SEEN_KEY),
        db.query(`SELECT 1 FROM simplefin_sync_runs WHERE status = 'ok' AND imported > 0 LIMIT 1`),
      ]);
      let greeting = kept?.date === day ? kept.text : undefined;
      if (greeting === undefined && accounts.length > 0) {
        greeting = calGreeting({ accounts, transactions, rules, exceptions, today: day, thresholdCents: settings.lowBalanceThresholdCents, ignoredKeys: new Set(settings.ignoredRecurring ?? []), cancelled: cancelledSeries(settings) }).text;
        await put(DAY_KEY, { date: day, text: greeting });
      }
      const shown = new Set(seen ?? []);
      const celebration = calCelebrations({ accounts, transactions, budgets: settings.budgets ?? [], today: day, bankSynced: synced.rows.length > 0 }).find((each) => !shown.has(each.key));
      return { around: true, ...(greeting && { greeting }), ...(celebration && { celebration }) };
    },

    /** A celebration was shown: never again. One statement, so two at once can't lose either. */
    async seen(key: string): Promise<void> {
      await db.query(
        `INSERT INTO settings (key, value) VALUES ($1, jsonb_build_array($2::text))
         ON CONFLICT (key) DO UPDATE SET value = CASE WHEN settings.value @> jsonb_build_array($2::text) THEN settings.value ELSE settings.value || jsonb_build_array($2::text) END`,
        [SEEN_KEY, key],
      );
    },
  };
}
