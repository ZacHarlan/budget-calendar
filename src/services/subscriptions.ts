import type { AppSettings, EnrichedTransaction, ISODate, NamedTransaction, PriceChange, Subscription, SubscriptionOverlap } from '../types';
import { isInternalCategory } from './categories';
import { dayIndex, daysBetween } from './dateUtils';
import { knownServiceOf } from './knownServices';
import { nameTransactions, seriesKeyOf } from './merchantTotals';

/**
 * Subscriptions: charges that come back at a steady price on a steady
 * rhythm — and what happens to that price. Retailers raise prices quietly,
 * so the point is to notice the first dearer charge, and to notice paying
 * for one service twice (two cards, two accounts) or for several that do the
 * same job.
 *
 * How a subscription is found, per payee series (payee, account, money out):
 *
 *  1. Charges are sorted into price tracks: the same price, give or take
 *     `SAME_PRICE` (tax wobbles a cent or two). Two charges at the same price
 *     within `SAME_CYCLE_DAYS` of each other are two subscriptions, not one
 *     (the same plan bought twice), so the second starts a parallel track.
 *     A track ends where the payee went quiet for much longer than its own
 *     rhythm (`MAX_SILENT_CYCLES`): the same price years later is a new
 *     subscription, not the old one resumed.
 *  2. A track is steady when it has enough charges (`MIN_CHARGES`, fewer for
 *     long rhythms — a year holds one renewal) at one of the rhythms below.
 *  3. A steady track is followed through price changes: a different price
 *     landing where its next charge was due, with the old price not charged
 *     again after it, is the same subscription at a new price. A single
 *     charge more than `MAX_UNCONFIRMED_RISE` dearer waits for a second one
 *     on the rhythm before it counts: on its own it is more likely a one-off
 *     purchase at the same store.
 *
 * Only payees a subscription can be: those in `SUBSCRIPTION_CATEGORIES`, or
 * a known service (Netflix, Walmart+) not filed under everyday spending.
 * Everywhere else equal prices line up by coincidence — the same grocery
 * total a year apart is not a yearly plan. Utilities are left out (budget
 * billing resets every few months; that is not a subscription getting
 * dearer), and so are the mortgage, giving, moves between the user's own
 * accounts, and money coming in.
 *
 * A subscription the user says they cancelled stops counting from that day
 * (a yearly plan would otherwise look running for half a year past its
 * renewal date). A charge after it — later than a bank's posting delay,
 * `LATE_POSTING_DAYS` — means it is still billing: it is running again, and
 * said once per charge, since that usually means a refund is owed. The same
 * price after a long silence is a new subscription, as above.
 *
 * Pure: the same transactions, day and cancellations always give the same answer.
 */

const SAME_PRICE = 0.015;
const SAME_CYCLE_DAYS = 3;
const MIN_CHARGES = 3;
const MIN_CHARGES_LONG = 2;
const LONG_RHYTHM_DAYS = 55;
const MAX_UNCONFIRMED_RISE = 0.5;
const MAX_SILENT_CYCLES = 3.5;
/** Longer than the longest rhythm: no track spans a silence like this, whatever its rhythm. */
const MAX_SILENT_DAYS = 400;
/** A charge posted this soon after the day a subscription was cancelled was made before it: banks post a day or more late. */
export const LATE_POSTING_DAYS = 3;
/** A price rise is news for this long after its first charge. */
const RECENT_CHANGE_DAYS = 60;
const SUBSCRIPTION_CATEGORIES: ReadonlySet<string> = new Set([
  'Subscriptions & Streaming',
  'Phone & Internet',
  'Insurance',
  'Fitness',
  'Entertainment',
  'Auto & Transportation',
]);
/** Where a known name is still just a purchase: a Walmart grocery run is not Walmart+. */
const EVERYDAY_CATEGORIES: ReadonlySet<string> = new Set([
  'Groceries', 'Dining & Takeout', 'Coffee', 'Fuel', 'Shopping', 'Home & Garden', 'Cash & ATM', 'Person-to-Person', 'Travel',
]);

const RHYTHMS: { min: number; max: number; days: number; label: string; per: string }[] = [
  { min: 12, max: 16, days: 14, label: 'every 2 weeks', per: 'every 2 weeks' },
  { min: 26, max: 35, days: 30.44, label: 'monthly', per: 'a month' },
  { min: 55, max: 66, days: 60.88, label: 'every 2 months', per: 'every 2 months' },
  { min: 84, max: 97, days: 91.31, label: 'quarterly', per: 'a quarter' },
  { min: 172, max: 192, days: 182.62, label: 'twice a year', per: 'every 6 months' },
  { min: 350, max: 380, days: 365.25, label: 'yearly', per: 'a year' },
];

/** The user's cancellations from the settings, as `findSubscriptions` takes them. */
export const cancelledFrom = (settings: Pick<AppSettings, 'cancelledSubscriptions'>): Map<string, ISODate> =>
  new Map((settings.cancelledSubscriptions ?? []).map(({ key, on }) => [key, on]));

/** "a month", "a year", … for a subscription's rhythm. */
export const perCharge = (subscription: Pick<Subscription, 'cadenceLabel'>): string =>
  RHYTHMS.find((rhythm) => rhythm.label === subscription.cadenceLabel)?.per ?? subscription.cadenceLabel;

interface Charge {
  date: ISODate;
  cents: number;
  row: NamedTransaction;
}

interface Track {
  price: number;
  charges: Charge[];
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

const samePrice = (a: number, b: number) => Math.abs(a - b) <= Math.max(1, Math.round(b * SAME_PRICE));

function tracksOf(charges: Charge[]): Track[] {
  const tracks: Track[] = [];
  for (const charge of charges) {
    const track = tracks.find((candidate) => {
      const gap = daysBetween(candidate.charges.at(-1)!.date, charge.date);
      return samePrice(charge.cents, candidate.price) && gap > SAME_CYCLE_DAYS && gap <= MAX_SILENT_DAYS;
    });
    if (track) track.charges.push(charge);
    else tracks.push({ price: charge.cents, charges: [charge] });
  }
  // A monthly price paid in one spring and again the next is two runs of it.
  return tracks.flatMap((track) => {
    const rhythm = rhythmOf(track);
    if (!rhythm) return [track];
    const runs: Track[] = [];
    for (const charge of track.charges) {
      const run = runs.at(-1);
      if (run && daysBetween(run.charges.at(-1)!.date, charge.date) <= rhythm.days * MAX_SILENT_CYCLES) run.charges.push(charge);
      else runs.push({ price: track.price, charges: [charge] });
    }
    return runs;
  });
}

/** The track's rhythm, when it has one steady enough to be a subscription. */
function rhythmOf(track: Track): (typeof RHYTHMS)[number] | null {
  const dates = track.charges.map((charge) => charge.date);
  if (dates.length < MIN_CHARGES_LONG) return null;
  const gaps = dates.slice(1).map((date, i) => daysBetween(dates[i]!, date));
  const gap = median(gaps);
  const rhythm = RHYTHMS.find((candidate) => gap >= candidate.min && gap <= candidate.max);
  if (!rhythm) return null;
  if (dates.length < (gap >= LONG_RHYTHM_DAYS ? MIN_CHARGES_LONG : MIN_CHARGES)) return null;
  // Most gaps on the rhythm (a skipped month is two of them, not a different rhythm).
  const tolerance = Math.max(4, rhythm.days * 0.2);
  const onRhythm = gaps.filter((g) => [1, 2, 3].some((n) => Math.abs(g - n * rhythm.days) <= tolerance)).length;
  return onRhythm / gaps.length >= 2 / 3 ? rhythm : null;
}

interface Chain {
  tracks: Track[];
  rhythm: (typeof RHYTHMS)[number];
  changes: PriceChange[];
}

/** Steady tracks followed through their price changes. */
function chainsOf(seriesKey: string, tracks: Track[]): Chain[] {
  const rhythms = new Map(tracks.map((track) => [track, rhythmOf(track)]));
  const used = new Set<Track>();
  const chains: Chain[] = [];
  const starts = tracks.filter((track) => rhythms.get(track)).sort((a, b) => a.charges[0]!.date.localeCompare(b.charges[0]!.date));
  for (const start of starts) {
    if (used.has(start)) continue;
    used.add(start);
    const rhythm = rhythms.get(start)!;
    const chain: Chain = { tracks: [start], rhythm, changes: [] };
    for (;;) {
      const current = chain.tracks.at(-1)!;
      const last = current.charges.at(-1)!;
      const due = dayIndex(last.date) + rhythm.days;
      const window = Math.max(5, rhythm.days * 0.25);
      const next = tracks
        .filter((track) => !used.has(track) && track.charges[0]!.date > last.date)
        .map((track) => ({ track, off: Math.abs(dayIndex(track.charges[0]!.date) - due) }))
        .filter(({ off }) => off <= window)
        .sort((a, b) => a.off - b.off)[0]?.track;
      if (!next) break;
      const first = next.charges[0]!;
      // The old price charged again afterwards: this was something else, not a new price.
      if (current.charges.some((charge) => charge.date > first.date)) break;
      const rise = (first.cents - current.price) / current.price;
      if (next.charges.length < 2 && rise > MAX_UNCONFIRMED_RISE) break;
      used.add(next);
      chain.tracks.push(next);
      chain.changes.push({ key: `price|${seriesKey}|${first.date}|${first.cents}`, date: first.date, fromCents: last.cents, toCents: first.cents });
    }
    chains.push(chain);
  }
  return chains;
}

interface SubscriptionFindings {
  /** Every subscription found, running ones first, then by what they cost a month. */
  subscriptions: Subscription[];
  /** Running subscriptions whose latest price change was a rise in the last `RECENT_CHANGE_DAYS` days. */
  increases: { subscription: Subscription; change: PriceChange }[];
  overlaps: SubscriptionOverlap[];
  /** Cancelled subscriptions charged again after the day they were cancelled; the key is per charge. */
  chargedAfterCancelling: { subscription: Subscription; key: string }[];
}

/** `cancelled`: the user's cancellations, subscription key → the day it counts from. */
export function findSubscriptions(transactions: EnrichedTransaction[], today: ISODate, cancelled: ReadonlyMap<string, ISODate> = new Map()): SubscriptionFindings {
  const named = nameTransactions(transactions).filter((row) => row.amountCents < 0 && row.date <= today && !isInternalCategory(row.effectiveCategory));
  const series = new Map<string, Charge[]>();
  for (const row of named) {
    const key = seriesKeyOf(row);
    series.set(key, [...(series.get(key) ?? []), { date: row.date, cents: -row.amountCents, row }]);
  }

  const subscriptions: Subscription[] = [];
  for (const [seriesKey, charges] of series) {
    if (charges.length < MIN_CHARGES_LONG) continue;
    charges.sort((a, b) => a.date.localeCompare(b.date) || a.row.id! - b.row.id!);
    const newest = charges.at(-1)!.row;
    const service = knownServiceOf([newest.displayMerchant, newest.merchant, newest.description]);
    const category = newest.effectiveCategory ?? '';
    if (!SUBSCRIPTION_CATEGORIES.has(category) && !(service && !EVERYDAY_CATEGORIES.has(category))) continue;
    for (const chain of chainsOf(seriesKey, tracksOf(charges))) {
      const all = chain.tracks.flatMap((track) => track.charges).sort((a, b) => a.date.localeCompare(b.date));
      const latest = all.at(-1)!;
      const amountCents = latest.cents;
      const key = `${seriesKey}#${all[0]!.date}`;
      const cancelledOn = cancelled.get(key);
      const chargedAfterCancel = cancelledOn !== undefined && daysBetween(cancelledOn, latest.date) > LATE_POSTING_DAYS;
      // Running while the next charge is not long overdue.
      const running = daysBetween(latest.date, today) <= chain.rhythm.days * 1.5 + 5;
      subscriptions.push({
        key,
        seriesKey,
        name: latest.row.displayMerchant,
        accountId: latest.row.accountId,
        ...(latest.row.effectiveCategory && { category: latest.row.effectiveCategory }),
        ...(service && { service }),
        cadenceDays: chain.rhythm.days,
        cadenceLabel: chain.rhythm.label,
        amountCents,
        monthlyCents: Math.round((amountCents * 30.44) / chain.rhythm.days),
        firstDate: all[0]!.date,
        lastDate: latest.date,
        chargeCount: all.length,
        active: running && (cancelledOn === undefined || chargedAfterCancel),
        ...(cancelledOn !== undefined && { cancelledOn }),
        ...(chargedAfterCancel && { chargedAfterCancel: true as const }),
        changes: chain.changes,
      });
    }
  }
  subscriptions.sort((a, b) => Number(b.active) - Number(a.active) || b.monthlyCents - a.monthlyCents || a.key.localeCompare(b.key));

  const running = subscriptions.filter((subscription) => subscription.active);
  const increases = running.flatMap((subscription) => {
    const change = subscription.changes.at(-1);
    return change && change.toCents > change.fromCents && daysBetween(change.date, today) <= RECENT_CHANGE_DAYS ? [{ subscription, change }] : [];
  });
  const chargedAfterCancelling = subscriptions
    .filter((subscription) => subscription.chargedAfterCancel)
    .map((subscription) => ({ subscription, key: `cancelled|${subscription.key}|${subscription.lastDate}` }));
  return { subscriptions, increases, overlaps: overlapsOf(running), chargedAfterCancelling };
}

const sameName = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '');

/**
 * The same service more than once (known by the list, else by name — across
 * accounts too), and several known services of one kind. A kind already
 * wholly explained by one service twice is not said again.
 */
function overlapsOf(running: Subscription[]): SubscriptionOverlap[] {
  const overlaps: SubscriptionOverlap[] = [];
  const total = (subscriptions: Subscription[]) => subscriptions.reduce((sum, subscription) => sum + subscription.monthlyCents, 0);
  const keyOf = (subscriptions: Subscription[]) =>
    [...new Set(subscriptions.map((subscription) => `${subscription.service?.id ?? sameName(subscription.name)}@${subscription.accountId}`))].sort().join(',');

  const byService = new Map<string, Subscription[]>();
  for (const subscription of running) {
    const id = subscription.service?.id ?? sameName(subscription.name);
    byService.set(id, [...(byService.get(id) ?? []), subscription]);
  }
  for (const [id, group] of [...byService].sort(([a], [b]) => a.localeCompare(b))) {
    if (group.length < 2) continue;
    overlaps.push({
      key: `overlap|same|${id}|${keyOf(group)}|${group.length}`,
      kind: 'same-service',
      label: group[0]!.service?.name ?? group[0]!.name,
      subscriptions: group,
      monthlyCents: total(group),
    });
  }

  const byKind = new Map<string, Subscription[]>();
  for (const subscription of running) {
    if (subscription.service) byKind.set(subscription.service.kind, [...(byKind.get(subscription.service.kind) ?? []), subscription]);
  }
  for (const [kind, group] of [...byKind].sort(([a], [b]) => a.localeCompare(b))) {
    if (new Set(group.map((subscription) => subscription.service!.id)).size < 2) continue;
    overlaps.push({
      key: `overlap|kind|${kind}|${keyOf(group)}`,
      kind: 'similar',
      label: group[0]!.service!.kindLabel,
      subscriptions: [...group].sort((a, b) => b.monthlyCents - a.monthlyCents),
      monthlyCents: total(group),
    });
  }
  return overlaps;
}
