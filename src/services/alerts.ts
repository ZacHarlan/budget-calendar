import type { Account, Alert, AlertDigest, AlertSettings, DesktopNotice, EnrichedTransaction, ISODate, LocalDeal, PriceChange, RecurringException, RecurringRule, Subscription, SubscriptionOverlap, WeeklySummary } from '../types';
import { isInternalCategory } from './categories';
import { addDaysISO, formatDayLabel, formatMonthYear, fromISODate, isoWeek } from './dateUtils';
import { type EmailItem, type EmailSection, renderEmailBody } from './emailLayout';
import { formatCentsAbs } from './money';
import { isPlanned } from './occasions';
import { debtsFrom, defaultBudgetCents, planPayoff } from './payoff';
import { calGreeting } from './calGreeting';
import { analyzeHistory, kindOf, projectPlan } from './planForecast';
import { cancelledSeriesOf } from './cancellations';
import { safeToSpend } from './safeToSpend';
import { findSubscriptions, perCharge } from './subscriptions';

/**
 * What the morning email says. Pure — the server decides when to send and
 * what was already sent; this decides what is worth saying, using the same
 * forecast, safe-to-spend and payoff code the app shows, so the email and
 * the screen never disagree.
 *
 * Only things that need a decision become alerts: a balance about to run
 * short, a bill due tomorrow, a payment that should have happened and has
 * not, a subscription that just got dearer, one paid for twice (or several
 * doing the same job), something bought regularly that's coming up and
 * cheaper at a local store (Shop Local, which decides which — the email only
 * says it). The Monday summary is the one thing sent regardless.
 *
 * Balances are judged account by account: money in savings does not stop
 * checking from overdrawing, and the overdraft fee is what the warning is
 * for.
 */

export const DEFAULT_ALERT_SETTINGS: AlertSettings = {
  enabled: false,
  lowBalance: true,
  billsDue: true,
  overdue: true,
  subscriptions: true,
  weekly: true,
  sendHour: 7,
};

/** How far ahead a low balance is worth warning about: time to act, not a vague worry. */
const LOW_BALANCE_DAYS = 14;
/** The weekly summary's look ahead for each account's low point. */
const SUMMARY_DAYS = 30;

/**
 * How long before the same alert may be sent again. A low balance still
 * ahead is worth a weekly reminder; a bill due, a missed payment and a week's
 * summary are each said once (their keys carry the date or week).
 */
export function repeatAfterDays(key: string): number | null {
  return key.startsWith('low|') ? 7 : null;
}

interface DigestInput {
  accounts: Account[];
  transactions: EnrichedTransaction[];
  rules: RecurringRule[];
  exceptions: RecurringException[];
  today: ISODate;
  thresholdCents: number;
  settings: AlertSettings;
  /** Include the weekly summary on any day (for a test email or a preview). */
  forceWeekly?: boolean;
  /** Proposals the user turned off on the Forecast page: not expected, so never "due" or "missing". */
  ignoredKeys?: ReadonlySet<string>;
  /** Subscription price changes and overlaps the user has seen and is fine with. */
  dismissedFindings?: ReadonlySet<string>;
  /** Subscriptions the user cancelled (key → the day it counts from): not running, and a charge after it is news. */
  cancelledSubscriptions?: ReadonlyMap<string, ISODate>;
  /** Shop Local's coming-up deals (server/shopLocal: only when Settings › Shop Local says to mention them). */
  localDeals?: LocalDeal[];
  /** Sign the Monday summary with Cal's line for the day (Settings › AI › Cal), by this name. */
  signOff?: { name: string };
}

const signed = (cents: number) => `${cents < 0 ? '−' : ''}${formatCentsAbs(cents)}`;

export function buildDigest(input: DigestInput): AlertDigest {
  const { accounts, transactions, rules, exceptions, today, thresholdCents, settings, ignoredKeys } = input;
  // Any account can be watched (every one when none is ticked): its bills due and anything overdue are news.
  const all = accounts.filter((account) => account.id !== undefined);
  const chosen = new Set(settings.accountIds ?? []);
  const narrowed = all.filter((account) => chosen.has(account.id!));
  const watched = narrowed.length > 0 ? narrowed : all;
  const watchedIds = new Set(watched.map((account) => account.id!));
  // Only an account that holds money can run short: low balance, safe to spend and the Monday cash lines are theirs.
  // A card's balance is always owed, so a threshold would warn every day.
  const cash = watched.filter((account) => kindOf(account) === 'deposit');
  const cashIds = new Set(cash.map((account) => account.id!));
  const tomorrow = addDaysISO(today, 1);

  // One pass over the history; every view below is a cheap projection of it.
  const analysis = analyzeHistory({ accounts, transactions, rules, exceptions, today });
  // A subscription the user cancelled is never "due" or "missing" again.
  const cancelled = cancelledSeriesOf(input.cancelledSubscriptions ?? []);
  const plan = projectPlan(analysis, { months: 2, accountIds: watchedIds, ignoredKeys, cancelled });
  const lowest = (days: { date: ISODate; balanceCents: number }[]) =>
    days.reduce<{ date: ISODate; balanceCents: number } | null>((low, day) => (!low || day.balanceCents < low.balanceCents ? day : low), null);
  // Each account that holds money on its own.
  const perAccount = cash.map((account) => {
    // Only the balances are needed here: the overdue scan is done once, for all watched accounts, above.
    const days = projectPlan(analysis, { months: 2, accountIds: new Set([account.id!]), ignoredKeys, cancelled, withOverdue: false }).forecast.days;
    return {
      account,
      todayCents: days.find((day) => day.date === today)?.balanceCents ?? 0,
      soon: lowest(days.filter((day) => day.date <= addDaysISO(today, LOW_BALANCE_DAYS))),
      month: lowest(days.filter((day) => day.date <= addDaysISO(today, SUMMARY_DAYS))),
    };
  });
  const alerts: Alert[] = [];

  if (settings.lowBalance) {
    for (const { account, soon } of perAccount) {
      if (!soon || soon.balanceCents >= thresholdCents) continue;
      alerts.push({
        kind: 'low-balance',
        // Once per account and week of the low point: a warning that moves to a later week is a new situation.
        key: `low|${account.id}|${isoWeek(soon.date)}`,
        title: `${account.name} may drop to ${signed(soon.balanceCents)} on ${formatDayLabel(soon.date)}`,
        detail: `That is below your ${formatCentsAbs(thresholdCents)} low-balance threshold. Moving a due date or holding that much back avoids an overdraft fee.`,
        amountCents: soon.balanceCents,
        date: soon.date,
      });
    }
  }

  // Birthdays and anniversaries are planned spending, not bills: no "due tomorrow" for them.
  const occasionIds = new Set(rules.flatMap((rule) => (isPlanned(rule) && rule.id !== undefined ? [rule.id] : [])));
  const bills = plan.forecast.occurrences.filter((occurrence) => occurrence.amountCents < 0 && !occasionIds.has(occurrence.ruleId));

  if (settings.billsDue) {
    for (const occurrence of bills) {
      if (occurrence.date !== tomorrow) continue;
      alerts.push({
        kind: 'bill-due',
        // By payee and date — a proposal's id is renumbered on every run, so it cannot be the key.
        key: `due|${occurrence.accountId}|${occurrence.description}|${occurrence.date}`,
        title: `${occurrence.description} is due tomorrow — ${formatCentsAbs(occurrence.amountCents)}`,
        ...(isInternalCategory(occurrence.category) && { detail: 'A card or loan payment: paying late adds a fee and may raise the rate.' }),
        amountCents: occurrence.amountCents,
        date: occurrence.date,
      });
    }
  }

  if (settings.overdue) {
    for (const item of plan.overdue) {
      alerts.push({
        kind: 'overdue',
        key: `overdue|${item.key}`,
        title:
          item.kind === 'bill'
            ? `${item.description} hasn't gone out yet — usually around ${formatDayLabel(item.expectedDate)}`
            : `${item.description} hasn't arrived yet — usually around ${formatDayLabel(item.expectedDate)}`,
        detail: item.kind === 'bill' ? 'Check it was paid, or a late fee may follow.' : 'If it is late, the days ahead are tighter than the calendar shows.',
        amountCents: item.expectedCents,
        date: item.expectedDate,
      });
    }
  }

  if (settings.subscriptions !== false) {
    const found = findSubscriptions(analysis.transactions, today, input.cancelledSubscriptions);
    const dismissed = input.dismissedFindings ?? new Set<string>();
    const watching = (subscription: Subscription) => watchedIds.has(subscription.accountId);
    const nameOf = (accountId: number) => accounts.find((account) => account.id === accountId)?.name ?? 'an account';
    for (const { subscription, key } of found.chargedAfterCancelling) {
      if (watching(subscription)) alerts.push(chargedAfterCancelAlert(subscription, key, nameOf(subscription.accountId)));
    }
    for (const { subscription, change } of found.increases) {
      if (watching(subscription) && !dismissed.has(change.key)) alerts.push(priceIncreaseAlert(subscription, change, nameOf(subscription.accountId)));
    }
    for (const overlap of found.overlaps) {
      if (overlap.subscriptions.some(watching) && !dismissed.has(overlap.key)) alerts.push(overlapAlert(overlap, nameOf));
    }
  }

  for (const deal of input.localDeals ?? []) alerts.push(localDealAlert(deal));

  const isMonday = fromISODate(today).getDay() === 1;
  if (!input.forceWeekly && (!settings.weekly || !isMonday)) return { alerts };

  const spendable = safeToSpend({ accounts, transactions, rules, exceptions, today, thresholdCents, accountIds: cashIds, ignoredKeys, cancelled, analysis });
  const debts = debtsFrom(accounts, transactions, today);
  // The Debt tab's default budget, so the email and the tab name the same month.
  const payoff = debts.length > 0 ? planPayoff(debts, defaultBudgetCents(debts), 'avalanche', today) : null;

  const weekly: WeeklySummary = {
    key: `weekly|${isoWeek(today)}`,
    ...(cash.length > 0 && { balanceCents: perAccount.reduce((sum, { todayCents }) => sum + todayCents, 0) }),
    safeToSpend: spendable,
    billsNextWeek: bills
      .filter((o) => o.date > today && o.date <= addDaysISO(today, 7))
      .map((o) => ({ description: o.description, date: o.date, amountCents: o.amountCents })),
    lows: perAccount.flatMap(({ account, month }) => (month ? [{ accountId: account.id!, name: account.name, ...month }] : [])),
    ...(payoff && {
      debt: {
        owedCents: debts.reduce((sum, debt) => sum + debt.owedCents, 0),
        interestCents: payoff.totalInterestCents,
        ...(payoff.feasible && payoff.finishes && payoff.debtFreeMonth && { debtFreeMonth: payoff.debtFreeMonth }),
      },
    }),
    // Cal's line judges only what the email watches, like the rest of the summary.
    ...(input.signOff && {
      signOff: {
        name: input.signOff.name,
        text: calGreeting({
          accounts: watched,
          transactions: transactions.filter((tx) => watchedIds.has(tx.accountId)),
          rules: rules.filter((rule) => watchedIds.has(rule.accountId)),
          exceptions,
          today,
          thresholdCents,
          ignoredKeys,
          cancelled,
        }).text,
      },
    }),
  };
  return { alerts, weekly };
}

/** One line: the price, the store, what was paid last time — and stock only as the store's page said it. */
function localDealAlert(deal: LocalDeal): Alert {
  return {
    kind: 'local-deal',
    key: deal.key,
    title: `${deal.name}: ${formatCentsAbs(deal.priceCents)} at ${deal.storeName}, less than the ${formatCentsAbs(deal.lastPaidCents)} you paid last time`,
    detail: [
      `You usually buy it again around ${formatDayLabel(deal.dueDate)}.`,
      deal.inStock ? 'The store’s page says it’s in stock.' : 'Its page doesn’t say whether they have it on hand — check before you go.',
      deal.recurringName && `It’s your recurring “${deal.recurringName}” entry.`,
    ]
      .filter(Boolean)
      .join(' '),
    amountCents: -deal.priceCents,
    date: deal.dueDate,
  };
}

/** A charge after the day the user cancelled: said once per charge, since it usually means a refund is owed. */
function chargedAfterCancelAlert(subscription: Subscription, key: string, accountName: string): Alert {
  return {
    kind: 'cancelled-charged',
    key,
    title: `${subscription.name} charged ${formatCentsAbs(subscription.amountCents)} on ${formatDayLabel(subscription.lastDate)}, after you cancelled it`,
    detail: `Charged on ${accountName} — you marked it cancelled on ${formatDayLabel(subscription.cancelledOn!)}. Check the cancellation went through, and ask them for a refund.`,
    amountCents: -subscription.amountCents,
    date: subscription.lastDate,
  };
}

function priceIncreaseAlert(subscription: Subscription, change: PriceChange, accountName: string): Alert {
  const more = change.toCents - change.fromCents;
  const perYear = Math.round((more * 365.25) / subscription.cadenceDays);
  const percent = Math.round((more / change.fromCents) * 100);
  return {
    kind: 'price-increase',
    key: change.key,
    title: `${subscription.name} went up: ${formatCentsAbs(change.fromCents)} → ${formatCentsAbs(change.toCents)} ${perCharge(subscription)}`,
    detail: `${formatCentsAbs(more)} more (${percent}%), about ${formatCentsAbs(perYear)} a year — first charged ${formatDayLabel(change.date)} on ${accountName}. If you didn't agree to it, cancel or ask for the old price.`,
    amountCents: -change.toCents,
    date: change.date,
  };
}

function overlapAlert(overlap: SubscriptionOverlap, nameOf: (accountId: number) => string): Alert {
  const count = overlap.subscriptions.length;
  const each = overlap.subscriptions
    .map((subscription) => `${overlap.kind === 'similar' ? `${subscription.service?.name ?? subscription.name} ` : ''}${formatCentsAbs(subscription.amountCents)} ${perCharge(subscription)} on ${nameOf(subscription.accountId)}`)
    .join(' · ');
  return {
    kind: 'subscription-overlap',
    key: overlap.key,
    title:
      overlap.kind === 'same-service'
        ? `${overlap.label}: ${count} subscriptions, ${formatCentsAbs(overlap.monthlyCents)} a month together`
        : `${count} ${overlap.label}, ${formatCentsAbs(overlap.monthlyCents)} a month together`,
    detail:
      overlap.kind === 'same-service'
        ? `${each}. Paying twice for the same thing? If they are different plans, dismiss this on the Subscriptions tab.`
        : `${each}. Do you use them all?`,
    amountCents: -overlap.monthlyCents,
  };
}

// ---------------------------------------------------------------------------
// The email itself
// ---------------------------------------------------------------------------

const URGENCY: Record<Alert['kind'], number> = { 'low-balance': 0, overdue: 1, 'bill-due': 2, 'cancelled-charged': 3, 'price-increase': 4, 'subscription-overlap': 5, 'local-deal': 6 };

/** Subject names the most urgent thing, so the notification alone is useful. */
export function subjectFor(digest: AlertDigest): string {
  const top = [...digest.alerts].sort((a, b) => URGENCY[a.kind] - URGENCY[b.kind])[0];
  const more = digest.alerts.length > 1 ? ` (+${digest.alerts.length - 1} more)` : '';
  // Titles carry bank text, which can hold a line break — never valid in a mail header.
  if (top) return `${top.kind === 'low-balance' || top.kind === 'overdue' ? '⚠ ' : ''}${top.title}${more}`.replace(/\s+/g, ' ');
  if (digest.weekly) {
    const s = digest.weekly.safeToSpend;
    return s.applicable && s.amountCents > 0
      ? `Your week ahead — ${formatCentsAbs(s.amountCents)} safe to spend until ${formatDayLabel(s.untilDate)}`
      : 'Your week ahead';
  }
  return 'Budget Calendar';
}

/** How many alerts a notification names before it says "and N more". */
const NOTICE_LINES = 3;

/**
 * The day's alerts as ONE notification on the computer (the desktop app):
 * a single alert is the notice; several are counted in the title and named,
 * most urgent first, in the body. Null when there is nothing to say — the
 * Monday summary is an email's business, never a notification.
 */
export function desktopNotice(alerts: Alert[]): DesktopNotice | null {
  // Titles carry bank text, which can hold a line break.
  const line = (text: string) => text.replace(/\s+/g, ' ').trim();
  const sorted = [...alerts].sort((a, b) => URGENCY[a.kind] - URGENCY[b.kind]);
  const [only] = sorted;
  if (!only) return null;
  if (sorted.length === 1) return { title: line(only.title), body: only.detail ? line(only.detail) : '' };
  const more = sorted.length - NOTICE_LINES;
  return {
    title: `${sorted.length} things need a look`,
    body: [...sorted.slice(0, NOTICE_LINES).map((alert) => line(alert.title)), ...(more > 0 ? [`and ${more} more`] : [])].join('\n'),
  };
}

/** Every item a bullet (see emailLayout): what needs attention first, then the week ahead and the check-in. */
export function renderDigestEmail(digest: AlertDigest, appUrl: string): { subject: string; text: string; html: string } {
  const sections: EmailSection[] = [];
  if (digest.alerts.length > 0) {
    sections.push({
      title: 'Needs attention',
      items: [...digest.alerts].sort((a, b) => URGENCY[a.kind] - URGENCY[b.kind]).map((alert) => ({ main: alert.title, ...(alert.detail && { sub: alert.detail }) })),
    });
  }

  const w = digest.weekly;
  if (w) {
    const items: EmailItem[] = [];
    if (w.balanceCents !== undefined) items.push({ main: `Balance today: ${signed(w.balanceCents)}` });
    if (w.safeToSpend.applicable) {
      items.push({
        main:
          w.safeToSpend.amountCents > 0
            ? `Safe to spend: ${formatCentsAbs(w.safeToSpend.amountCents)} until ${formatDayLabel(w.safeToSpend.untilDate)}`
            : `Nothing spare until ${formatDayLabel(w.safeToSpend.untilDate)} — the balance gets to ${signed(w.safeToSpend.lowBalanceCents)} on ${formatDayLabel(w.safeToSpend.lowDate)}`,
      });
    }
    if (w.billsNextWeek.length > 0) {
      const total = w.billsNextWeek.reduce((sum, bill) => sum + bill.amountCents, 0);
      items.push({
        main: `${w.billsNextWeek.length} ${w.billsNextWeek.length === 1 ? 'bill' : 'bills'} due this week, ${formatCentsAbs(total)} in all`,
        children: w.billsNextWeek.map((bill) => `${formatDayLabel(bill.date)}: ${bill.description} ${formatCentsAbs(bill.amountCents)}`),
      });
    }
    if (w.lows.length > 0) {
      items.push({
        main: 'Lowest point in the next 30 days',
        children: w.lows.map((low) => `${low.name}: ${signed(low.balanceCents)} on ${formatDayLabel(low.date)}`),
      });
    }
    if (w.debt) {
      items.push({
        main: `Owed on connected debts: ${formatCentsAbs(w.debt.owedCents)}`,
        sub: w.debt.debtFreeMonth
          ? `At the pace you're paying: debt-free in ${formatMonthYear(`${w.debt.debtFreeMonth}-01`)}, with ${formatCentsAbs(w.debt.interestCents)} of interest along the way.`
          : "At the pace you're paying, the balance isn't coming down — see Plan › Debt payoff.",
      });
    }
    sections.push({ title: 'Your week ahead', items });

    if (w.assessment) {
      const { headline, summary, points, modelName } = w.assessment;
      const mark = { good: '▲', watch: '⚠', neutral: '•' } as const;
      sections.push({
        title: "How you're doing",
        items: [
          { main: headline, sub: summary },
          ...points.map((point) => ({ main: `${mark[point.tone]} ${point.title}`, sub: point.detail })),
          { main: `Written by ${modelName} from your totals; the app worked out every figure.` },
        ],
      });
    }
    if (w.signOff) sections.push({ title: `From ${w.signOff.name}`, items: [{ main: w.signOff.text }] });
  }

  return {
    subject: subjectFor(digest),
    ...renderEmailBody(sections, { appUrl, note: 'You get this because email alerts are on. Change or turn them off in Settings.' }),
  };
}
