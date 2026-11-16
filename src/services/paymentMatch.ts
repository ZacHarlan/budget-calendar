import type { ISODate, NamedTransaction, Occurrence, RecurringRule } from '../types';
import { addDaysISO, dayIndex } from './dateUtils';
import { seriesKeyOf } from './merchantTotals';
import { isOccasion } from './occasions';
import { cadenceDaysOf, previousSlot, scheduleBetween } from './recurrence';

/**
 * Which real transactions are the payments of an expected one: the same
 * payee, account and direction. One notion, used to stop a bill paid a few
 * days early from being projected again (calendar, forecast, safe to spend,
 * the "due tomorrow" email) and to tell whether a bill that was due has been
 * paid (overdue).
 *
 * The payee is what makes it the same payment. A Burrito Barn lunch is not
 * the Streamy bill because it costs about the same, and a transfer from
 * savings is not the paycheck. A proposal knows its payee — detection found
 * it by grouping that payee's transactions. A saved rule is linked to one by
 * its history: the payee whose payments line up with the rule's past dates
 * and amount, so a rule typed as "Rent" still finds the property manager's
 * bank text, which no name match would.
 *
 * And the cycle: a payment belongs to the occurrence it is closest to, so
 * last week's paycheck posted a day late is last week's, not next week's.
 */

/** How far back a saved rule's payments are looked for: six months, or two of its own cycles when longer (a yearly bill). */
const LINK_LOOKBACK_DAYS = 180;
const lookbackDays = (rule: RecurringRule) => Math.max(LINK_LOOKBACK_DAYS, 2 * cadenceDaysOf(rule.frequency) + 30);
const LINK_AMOUNT_TOLERANCE = 0.2;
/** A bill that went up is still that bill; a payment far off its size is something else. */
const RECONCILE_AMOUNT_TOLERANCE = 0.35;
/** The earliest a payment is taken as covering an upcoming occurrence. */
const MAX_EARLY_DAYS = 16;

/** Words about how money moved, never who it went to. */
const CHANNEL_WORDS = new Set([
  'ach', 'autopay', 'bill', 'card', 'check', 'com', 'credit', 'debit', 'deposit', 'direct', 'draft', 'electronic', 'eft', 'from',
  'inc', 'llc', 'ltd', 'mobile', 'online', 'payment', 'pmt', 'pos', 'purchase', 'recurring', 'the', 'transfer', 'type', 'web',
  'withdrawal', 'www', 'xfer', 'and', 'for',
]);

function payeeWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((word) => word.length >= 3 && !CHANNEL_WORDS.has(word)),
  );
}

/**
 * Whether two names are the same payee: the same name ("AT&T" and "AT&T" —
 * what a saved proposal carries), or a shared real word ("Verizon Wireless"
 * ~ "VERIZON WRLS PMT").
 */
export function namesOverlap(a: string, b: string): boolean {
  if (a.trim() !== '' && a.trim().toLowerCase() === b.trim().toLowerCase()) return true;
  const words = payeeWords(a);
  if (words.size === 0) return false;
  for (const word of payeeWords(b)) if (words.has(word)) return true;
  return false;
}

/**
 * How closely two names match: 2 when one holds every word of the other ("Chat Service" and "Acme Chat
 * Service": a payee the bank renamed), 1 when they only share a word ("Fabrikam Energy" and "Contoso
 * Energy": maybe not the same payee at all), 0 when they aren't the same payee.
 */
function nameCloseness(a: string, b: string): number {
  if (!namesOverlap(a, b)) return 0;
  if (a.trim().toLowerCase() === b.trim().toLowerCase()) return 2;
  const [wordsA, wordsB] = [payeeWords(a), payeeWords(b)];
  const within = (small: Set<string>, big: Set<string>) => small.size > 0 && [...small].every((word) => big.has(word));
  return within(wordsA, wordsB) || within(wordsB, wordsA) ? 2 : 1;
}

/** How far from a scheduled date a payment may land and still line up with it. */
const slotWindowDays = (rule: RecurringRule): number => Math.min(7, Math.floor(cadenceDaysOf(rule.frequency) / 2));

const withinTolerance = (cents: number, expectedCents: number, tolerance: number): boolean => {
  const expected = Math.abs(expectedCents);
  return Math.abs(Math.abs(cents) - expected) <= expected * tolerance;
};

/**
 * Saved rules → the payee series (`seriesKeyOf`) their real payments belong
 * to. Payments line up with the rule's past dates (same account, direction
 * and roughly the amount). A payee whose name matches the rule's wins when it
 * lines up at all — the closest name, then the most recently paid (a payee
 * the bank renamed links to its current name). A payee under another name
 * needs two dates AND to be paid like a bill (about once a cycle, or the very
 * same amount twice): a store shopped at all the time lines up with any
 * small bill by size alone, and size alone is never a payee. With nothing
 * lined up, the closest name match. Unlinked rules are left out.
 */
export function linkRulesToSeries(rules: RecurringRule[], history: NamedTransaction[], today: ISODate): Map<number, string> {
  const links = new Map<number, string>();
  for (const rule of rules) {
    // An occasion is spent anywhere, on anything: no payee stands for it.
    if (rule.id === undefined || isOccasion(rule)) continue;
    const since = addDaysISO(today, -lookbackDays(rule));
    const sign = Math.sign(rule.amountCents);
    const candidates = history.filter(
      (tx) => tx.accountId === rule.accountId && Math.sign(tx.amountCents) === sign && tx.date >= since && tx.date <= today,
    );
    if (candidates.length === 0) continue;

    const window = slotWindowDays(rule);
    const lined = new Map<string, { slots: Set<ISODate>; exact: Set<ISODate> }>();
    for (const slot of scheduleBetween(rule, since, today)) {
      const slotDay = dayIndex(slot);
      for (const tx of candidates) {
        if (Math.abs(dayIndex(tx.date) - slotDay) > window || !withinTolerance(tx.amountCents, rule.amountCents, LINK_AMOUNT_TOLERANCE)) continue;
        const key = seriesKeyOf(tx);
        const entry = lined.get(key) ?? { slots: new Set(), exact: new Set() };
        entry.slots.add(slot);
        if (tx.amountCents === rule.amountCents) entry.exact.add(slot);
        lined.set(key, entry);
      }
    }
    const paymentsIn = new Map<string, number>();
    for (const tx of candidates) paymentsIn.set(seriesKeyOf(tx), (paymentsIn.get(seriesKeyOf(tx)) ?? 0) + 1);

    // Size alone never makes a payee: a store shopped at all the time has a purchase of about any
    // small bill's size near any date. So the payee whose name matches wins whenever it lines up at
    // all — the one paid most recently, so a payee the bank renamed links to its current name. A
    // payee under another name ("Rent" paid to a property manager) qualifies only when it is paid
    // like a bill: about once a cycle, or the very same amount on two of the rule's dates.
    // Among named payees, the closest name first ("energy" alone doesn't make the gas bill the electric one).
    let best: { key: string; closeness: number; last: ISODate; slots: number } | null = null;
    const better = (a: NonNullable<typeof best>, b: NonNullable<typeof best>) =>
      a.closeness !== b.closeness
        ? a.closeness > b.closeness
        : a.closeness > 0
          ? a.last > b.last || (a.last === b.last && a.slots > b.slots)
          : a.slots > b.slots || (a.slots === b.slots && a.last > b.last);
    for (const [key, { slots, exact }] of [...lined].sort(([a], [b]) => a.localeCompare(b))) {
      const closeness = nameCloseness(rule.description, key.slice(0, key.indexOf('|')));
      const billLike = (paymentsIn.get(key) ?? 0) <= 2 * slots.size || exact.size >= 2;
      if (closeness === 0 && (slots.size < 2 || !billLike)) continue;
      const candidate = { key, closeness, last: [...slots].sort().at(-1)!, slots: slots.size };
      if (!best || better(candidate, best)) best = candidate;
    }
    let link = best?.key;
    if (!link) {
      // Nothing lined up by size (the price changed): the closest name, most recently paid.
      let byName: { tx: NamedTransaction; closeness: number } | undefined;
      for (const tx of candidates) {
        const closeness = Math.max(nameCloseness(rule.description, tx.displayMerchant), nameCloseness(rule.description, tx.description));
        if (closeness > 0 && (!byName || closeness > byName.closeness || (closeness === byName.closeness && tx.date > byName.tx.date))) byName = { tx, closeness };
      }
      if (byName) link = seriesKeyOf(byName.tx);
    }
    if (link) links.set(rule.id, link);
  }
  return links;
}

export interface PaymentMatcher {
  /** The payee series a rule's payments belong to, when known. */
  seriesOf(ruleId: number): string | undefined;
  /**
   * Real transactions that are this rule's payments — its payee, account and
   * direction, any amount — oldest first. Empty when the rule's payee is
   * unknown (no series, no name match).
   */
  paymentsOf(rule: RecurringRule): NamedTransaction[];
  /**
   * Drops upcoming occurrences a real payment has already covered: a bill due
   * on the 10th but paid on the 7th must not also come out on the 10th. Each
   * payment covers one occurrence, the one it is closest to.
   */
  reconcile(occurrences: Occurrence[]): Occurrence[];
}

export function createPaymentMatcher(input: {
  /** Saved rules and proposals being projected. */
  rules: RecurringRule[];
  /** Named transactions (see nameTransactions): history, plus any future-dated rows already on the books. */
  transactions: NamedTransaction[];
  today: ISODate;
  /** Series already known — a proposal's, from detection. Saved rules not listed are linked by history. */
  knownSeries?: ReadonlyMap<number, string>;
}): PaymentMatcher {
  const { rules, transactions, today } = input;
  const links = new Map(input.knownSeries ?? []);
  const unlinked = rules.filter((rule) => rule.id !== undefined && !links.has(rule.id));
  const history = transactions.filter((tx) => tx.date <= today);
  for (const [ruleId, key] of linkRulesToSeries(unlinked, history, today)) links.set(ruleId, key);

  const bySeries = new Map<string, NamedTransaction[]>();
  for (const tx of [...transactions].sort((a, b) => a.date.localeCompare(b.date))) {
    if (tx.amountCents === 0) continue;
    const key = seriesKeyOf(tx);
    const list = bySeries.get(key);
    if (list) list.push(tx);
    else bySeries.set(key, [tx]);
  }

  const cache = new Map<number, NamedTransaction[]>();
  const paymentsOf = (rule: RecurringRule): NamedTransaction[] => {
    // Nothing "pays" a birthday: a $300 purchase near one is not it being covered.
    if (isOccasion(rule)) return [];
    const cached = rule.id === undefined ? undefined : cache.get(rule.id);
    if (cached) return cached;
    const key = rule.id === undefined ? undefined : links.get(rule.id);
    const sign = Math.sign(rule.amountCents);
    const payments = key
      ? (bySeries.get(key) ?? [])
      : transactions
          .filter(
            (tx) =>
              tx.accountId === rule.accountId &&
              Math.sign(tx.amountCents) === sign &&
              (namesOverlap(rule.description, tx.displayMerchant) || namesOverlap(rule.description, tx.description)),
          )
          .sort((a, b) => a.date.localeCompare(b.date));
    if (rule.id !== undefined) cache.set(rule.id, payments);
    return payments;
  };

  const ruleById = new Map(rules.flatMap((rule) => (rule.id === undefined ? [] : [[rule.id, rule] as const])));

  return {
    seriesOf: (ruleId) => links.get(ruleId),
    paymentsOf,
    reconcile(occurrences) {
      const todayIndex = dayIndex(today);
      const used = new Set<NamedTransaction>();
      const covered = new Set<Occurrence>();
      for (const occurrence of [...occurrences].sort((a, b) => a.date.localeCompare(b.date))) {
        const due = dayIndex(occurrence.date);
        if (due <= todayIndex || due > todayIndex + MAX_EARLY_DAYS) continue;
        const rule = ruleById.get(occurrence.ruleId);
        if (!rule) continue;
        const before = previousSlot(rule, occurrence.originalDate);
        const beforeIndex = before === undefined ? undefined : dayIndex(before);

        let best: NamedTransaction | null = null;
        for (const tx of paymentsOf(rule)) {
          if (used.has(tx) || tx.accountId !== occurrence.accountId || Math.sign(tx.amountCents) !== Math.sign(occurrence.amountCents)) continue;
          const paid = dayIndex(tx.date);
          const early = due - paid;
          if (early < 0 || early > MAX_EARLY_DAYS) continue;
          // Closer to the occurrence before this one? Then it paid that one.
          if (beforeIndex !== undefined && paid - beforeIndex <= early) continue;
          if (!withinTolerance(tx.amountCents, occurrence.amountCents, RECONCILE_AMOUNT_TOLERANCE)) continue;
          if (!best || tx.date > best.date) best = tx;
        }
        if (best) {
          used.add(best);
          covered.add(occurrence);
        }
      }
      return occurrences.filter((occurrence) => !covered.has(occurrence));
    },
  };
}
