import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Account, AiUsage, EnrichedTransaction, ISODate, WeeklyAssessment } from '../../src/types';
import { modelDisplayName } from '../../src/services/aiModels';
import { computeDailySummaries } from '../../src/services/balance';
import { addDaysISO, addMonthsISO, daysInMonthOf, isoWeek, monthStartISO } from '../../src/services/dateUtils';
import { formatCents } from '../../src/services/money';
import { kindOf } from '../../src/services/planForecast';
import type { Db } from '../db/client';
import type { Repos } from '../repos';
import { computeAggregates } from './aggregates';
import { UNCATEGORIZED } from './categories';
import type { AiClient } from './client';
import { descriptionKey } from './descriptionKey';
import type { AiProvider } from './models';
import { systemPrompt, TOOL_NAMES } from './prompts';

/**
 * The Monday email's "How you're doing": the week, the month and the year
 * against the ones before. As with reports, the app computes every figure
 * (the Reports aggregates) and the model only interprets them — it receives
 * totals and changes by category and balance, never a transaction, a name,
 * an id or an account number. A comparison the history can't support (a
 * year ago, before the data begins) is marked unavailable, never guessed.
 *
 * Costs are bounded: at most one model call (+1 corrective retry) per ISO
 * week, cached in ai_weekly_assessments, so a retried or test email in the
 * same week reuses it. A failure never holds up the email.
 */

const money = (cents: number) => formatCents(cents);
const percent = (now: number, before: number) => (before === 0 ? null : `${now >= before ? '+' : '−'}${Math.round((Math.abs(now - before) / Math.abs(before)) * 100)}%`);

interface Period {
  label: string;
  start: ISODate;
  end: ISODate;
}

type Categorized = { date: ISODate; amountCents: number; merchant: string; category: string };

/** A comparison of two stretches of time, everything worked out. */
function compare(rows: Categorized[], current: Period, previous: Period, historyStart: ISODate | null) {
  if (current.start > current.end) return { comparison: `${current.label} vs ${previous.label}`, available: false, why: 'Nothing to compare yet: the period has only just begun.' };
  if (historyStart === null || historyStart > previous.start) {
    return { comparison: `${current.label} vs ${previous.label}`, available: false, why: `Not enough history: the data begins ${historyStart ?? 'nowhere yet'}.` };
  }
  const within = (period: Period) => computeAggregates(rows.filter((row) => row.date >= period.start && row.date <= period.end), period.start, period.end);
  const now = within(current);
  const before = within(previous);
  const totals = (a: typeof now) => ({
    income: money(a.incomeCents),
    spending: money(a.spendingCents),
    net: money(a.netCents),
    saved_share_of_income: a.incomeCents > 0 ? `${Math.round((a.netCents / a.incomeCents) * 100)}%` : 'no income',
  });
  const spentIn = (a: typeof now) => new Map(a.byCategory.map((row) => [row.category, row.spentCents]));
  const nowByCategory = spentIn(now);
  const beforeByCategory = spentIn(before);
  const categoryChanges = [...new Set([...nowByCategory.keys(), ...beforeByCategory.keys()])]
    .map((category) => ({ category, now: nowByCategory.get(category) ?? 0, before: beforeByCategory.get(category) ?? 0 }))
    .filter((row) => row.now !== row.before)
    .sort((a, b) => Math.abs(b.now - b.before) - Math.abs(a.now - a.before))
    .slice(0, 6)
    .map((row) => ({
      category: row.category,
      [current.label]: money(row.now),
      [previous.label]: money(row.before),
      change: `${row.now >= row.before ? '+' : '−'}${money(Math.abs(row.now - row.before))}`,
      ...(percent(row.now, row.before) && { change_percent: percent(row.now, row.before) }),
    }));
  return {
    comparison: `${current.label} (${current.start} to ${current.end}) vs ${previous.label} (${previous.start} to ${previous.end})`,
    available: true,
    [current.label]: totals(now),
    [previous.label]: totals(before),
    change: {
      spending: `${now.spendingCents >= before.spendingCents ? '+' : '−'}${money(Math.abs(now.spendingCents - before.spendingCents))}`,
      income: `${now.incomeCents >= before.incomeCents ? '+' : '−'}${money(Math.abs(now.incomeCents - before.incomeCents))}`,
      net: `${now.netCents >= before.netCents ? '+' : '−'}${money(Math.abs(now.netCents - before.netCents))}`,
      ...(percent(now.spendingCents, before.spendingCents) && { spending_percent: percent(now.spendingCents, before.spendingCents) }),
    },
    biggest_category_changes: categoryChanges,
  };
}

/** The same day-of-month `months` earlier, kept inside that month. */
const sameDayMonthsBefore = (iso: ISODate, months: number): ISODate => {
  const start = addMonthsISO(monthStartISO(iso), -months);
  return `${start.slice(0, 8)}${String(Math.min(Number(iso.slice(8, 10)), daysInMonthOf(start))).padStart(2, '0')}`;
};

/**
 * Everything the check-in may say, worked out from the whole household's
 * history (every account, as Reports does) up to yesterday — today is still
 * happening.
 */
export function weeklyFacts(input: { accounts: Account[]; transactions: EnrichedTransaction[]; today: ISODate }) {
  const { accounts, today } = input;
  const yesterday = addDaysISO(today, -1);
  const history = input.transactions.filter((tx) => tx.date <= yesterday);
  const historyStart = history.reduce<ISODate | null>((first, tx) => (first === null || tx.date < first ? tx.date : first), null);
  const rows: Categorized[] = history.map((tx) => ({
    date: tx.date,
    amountCents: tx.amountCents,
    merchant: tx.merchant?.trim() || descriptionKey(tx.description),
    category: tx.effectiveCategory ?? UNCATEGORIZED,
  }));

  const monthStart = monthStartISO(today);
  const lastMonthStart = addMonthsISO(monthStart, -1);
  const yearStart = `${today.slice(0, 4)}-01-01`;
  const lastYearStart = `${Number(today.slice(0, 4)) - 1}-01-01`;
  const period = (label: string, start: ISODate, end: ISODate): Period => ({ label, start, end });

  // Balances: what the accounts that hold money have, and what the cards and loans owe.
  const balanceOn = (kind: 'deposit' | 'debt', date: ISODate) => {
    const inKind = accounts.filter((account) => kindOf(account) === kind);
    if (inKind.length === 0) return null;
    const day = computeDailySummaries({ accounts: inKind, transactions: input.transactions.filter((tx) => tx.date <= today), occurrences: [], rangeStart: date, rangeEnd: date }).get(date);
    return day ? (kind === 'debt' ? -day.endBalanceCents : day.endBalanceCents) : null;
  };
  const balances = (kind: 'deposit' | 'debt') => {
    const now = balanceOn(kind, yesterday);
    if (now === null) return null;
    const weekAgo = balanceOn(kind, addDaysISO(yesterday, -7))!;
    const monthAgo = balanceOn(kind, addDaysISO(yesterday, -30))!;
    return { now: money(now), a_week_before: money(weekAgo), thirty_days_before: money(monthAgo), change_over_30_days: `${now >= monthAgo ? '+' : '−'}${money(Math.abs(now - monthAgo))}` };
  };

  return {
    today,
    figures_through: yesterday,
    history_begins: historyStart ?? 'no transactions yet',
    week_over_week: compare(rows, period('last_7_days', addDaysISO(today, -7), yesterday), period('the_7_days_before', addDaysISO(today, -14), addDaysISO(today, -8)), historyStart),
    month_to_date: compare(
      rows,
      period('this_month_so_far', monthStart, yesterday),
      period('same_days_last_month', lastMonthStart, sameDayMonthsBefore(yesterday, 1)),
      historyStart,
    ),
    month_over_month: compare(rows, period('last_month', lastMonthStart, addDaysISO(monthStart, -1)), period('the_month_before', addMonthsISO(lastMonthStart, -1), addDaysISO(lastMonthStart, -1)), historyStart),
    year_over_year: compare(
      rows,
      period('this_year_so_far', yearStart, yesterday),
      period('same_days_last_year', lastYearStart, `${Number(yesterday.slice(0, 4)) - 1}${yesterday.slice(4)}`.replace(/-02-29$/, '-02-28')),
      historyStart,
    ),
    money_in_accounts_that_hold_money: balances('deposit'),
    owed_on_cards_and_loans: balances('debt'),
  };
}

const checkIn = z.object({
  headline: z.string().min(1).max(140),
  summary: z.string().min(1).max(900),
  points: z
    .array(z.object({ title: z.string().min(1).max(100), detail: z.string().min(1).max(400), tone: z.enum(['good', 'watch', 'neutral']) }))
    .max(5),
});

async function writeCheckIn(ai: AiClient, facts: ReturnType<typeof weeklyFacts>, instructions?: string): Promise<{ assessment: WeeklyAssessment; usage: AiUsage }> {
  const { data, usage } = await ai.callTool({
    system: systemPrompt('weekly', instructions),
    user: `Here are this week's figures (JSON):\n${JSON.stringify(facts, null, 1)}\n\nCall ${TOOL_NAMES.weekly} with the check-in.`,
    tool: {
      name: TOOL_NAMES.weekly,
      description: 'The weekly check-in for the email.',
      input_schema: {
        type: 'object',
        properties: {
          headline: { type: 'string', description: 'One line, at most 140 characters.' },
          summary: { type: 'string', description: '2–4 sentences on the overall direction.' },
          points: {
            type: 'array',
            maxItems: 5,
            items: {
              type: 'object',
              properties: { title: { type: 'string' }, detail: { type: 'string' }, tone: { type: 'string', enum: ['good', 'watch', 'neutral'] } },
              required: ['title', 'detail', 'tone'],
            },
          },
        },
        required: ['headline', 'summary', 'points'],
      },
    },
    schema: checkIn,
    maxTokens: 4_000,
    effort: 'medium',
  });
  return { assessment: { ...data, modelName: modelDisplayName(ai.model) }, usage };
}

export type WeeklyAssessor = ReturnType<typeof createWeeklyAssessor>;

/** Which version of the check-in prompt wrote a check-in: '' for the built-in one, else a hash of the user's. */
const promptKey = (instructions: string | undefined) => (instructions?.trim() ? createHash('sha256').update(instructions.trim()).digest('hex').slice(0, 16) : '');

export function createWeeklyAssessor({ db, repos, ai }: { db: Db; repos: Repos; ai: AiProvider }) {
  /** One in flight per week and prompt: a test email and the scheduled one arriving together pay once. */
  const inFlight = new Map<string, Promise<WeeklyAssessment | null>>();

  async function produce(today: ISODate, week: string, key: string, client: AiClient | null, instructions: string | undefined): Promise<WeeklyAssessment | null> {
    const { rows } = await db.query<{ assessment: WeeklyAssessment }>('SELECT assessment FROM ai_weekly_assessments WHERE week = $1 AND prompt_key = $2', [week, key]);
    if (rows[0]) return rows[0].assessment;
    if (!client) return null;
    const [accounts, transactions] = await Promise.all([repos.listAccounts(), repos.listTransactionsThrough(today)]);
    try {
      const { assessment, usage } = await writeCheckIn(client, weeklyFacts({ accounts, transactions, today }), instructions);
      await db.query(
        `INSERT INTO ai_weekly_assessments (week, prompt_key, assessment, model, usage) VALUES ($1, $2, $3::text::jsonb, $4, $5::text::jsonb)
         ON CONFLICT (week, prompt_key) DO NOTHING`,
        [week, key, JSON.stringify(assessment), client.model, JSON.stringify(usage)],
      );
      return assessment;
    } catch (error) {
      // Never echoed: the email goes out without the check-in.
      console.error(`[ai] weekly check-in failed: ${error instanceof Error ? error.name : 'error'}`);
      return null;
    }
  }

  return {
    /**
     * This week's check-in from the prompt in use: the one already written,
     * or written now. Null when the AI is not set up or failed.
     */
    async forWeek(today: ISODate): Promise<WeeklyAssessment | null> {
      const week = isoWeek(today);
      const { client, prompts } = await ai.job();
      const key = promptKey(prompts.weekly);
      const flight = `${week}|${key}`;
      const running = inFlight.get(flight);
      if (running) return running;
      const work = produce(today, week, key, client, prompts.weekly).finally(() => inFlight.delete(flight));
      inFlight.set(flight, work);
      return work;
    },
  };
}
