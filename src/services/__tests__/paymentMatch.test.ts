import { describe, expect, test } from 'vitest';
import type { EnrichedTransaction, Frequency, Occurrence, RecurringRule } from '../../types';
import { nameTransactions, seriesKeyOf } from '../merchantTotals';
import { createPaymentMatcher, linkRulesToSeries, namesOverlap } from '../paymentMatch';
import { expandOccurrences } from '../recurrence';
import { addDaysISO } from '../dateUtils';

const TODAY = '2026-09-08';

let nextId = 1;
const tx = (date: string, amountCents: number, merchant: string, accountId = 1, description = merchant.toUpperCase()): EnrichedTransaction => ({
  id: nextId++,
  accountId,
  date,
  description,
  amountCents,
  source: 'simplefin',
  createdAt: '',
  merchant,
});

const rule = (id: number, description: string, amountCents: number, frequency: Frequency, startDate: string, accountId = 1): RecurringRule => ({
  id,
  accountId,
  description,
  amountCents,
  frequency,
  startDate,
  createdAt: '',
});

const monthly = (day: number): Frequency => ({ kind: 'monthlyDay', day });

/** Every occurrence of `rules` in the next few weeks, then what reconciling leaves. */
function kept(rules: RecurringRule[], transactions: EnrichedTransaction[], knownSeries?: Map<number, string>): string[] {
  const named = nameTransactions(transactions);
  const matcher = createPaymentMatcher({ rules, transactions: named, today: TODAY, knownSeries });
  const occurrences: Occurrence[] = expandOccurrences(rules, [], '2026-09-09', '2026-10-15');
  return matcher.reconcile(occurrences).map((o) => `${o.description} ${o.date}`);
}

/** A proposal: its payee series is known, as detection hands it over. */
const proposalOf = (r: RecurringRule, merchant: string, accountId = 1, direction: 'in' | 'out' = r.amountCents > 0 ? 'in' : 'out') =>
  new Map([[r.id!, `${merchant}|${direction}|${accountId}`]]);

describe('reconciling projected occurrences with real payments', () => {
  test('a bill already paid a few days early is not projected again', () => {
    const phone = rule(-1, 'Phone Co', -8_000, monthly(10), '2026-08-10');
    expect(kept([phone], [tx('2026-09-07', -8_000, 'Phone Co')], proposalOf(phone, 'Phone Co'))).toEqual(['Phone Co 2026-10-10']);
  });

  test('without a payment it stays', () => {
    const phone = rule(-1, 'Phone Co', -8_000, monthly(10), '2026-08-10');
    expect(kept([phone], [], proposalOf(phone, 'Phone Co'))).toEqual(['Phone Co 2026-09-10', 'Phone Co 2026-10-10']);
  });

  test("last cycle's payment does not cover this cycle", () => {
    const phone = rule(-1, 'Phone Co', -8_000, monthly(10), '2026-08-10');
    expect(kept([phone], [tx('2026-08-10', -8_000, 'Phone Co')], proposalOf(phone, 'Phone Co'))).toContain('Phone Co 2026-09-10');
  });

  test('REGRESSION: an unrelated purchase of about the same size is not the bill', () => {
    const streaming = rule(-1, 'Streamy', -1_599, monthly(10), '2026-08-10');
    const lunch = tx('2026-09-06', -1_450, 'Burrito Barn');
    expect(kept([streaming], [lunch], proposalOf(streaming, 'Streamy'))).toContain('Streamy 2026-09-10');
  });

  test('REGRESSION: a transfer from savings is not the paycheck', () => {
    const pay = rule(-1, 'Acme Corp', 200_000, monthly(11), '2026-08-11');
    const transfer = tx('2026-09-07', 180_000, 'Transfer from Savings');
    expect(kept([pay], [transfer], proposalOf(pay, 'Acme Corp'))).toContain('Acme Corp 2026-09-11');
  });

  test("REGRESSION: one subscription's early payment does not pay another", () => {
    const streamy = rule(-1, 'Streamy', -1_599, monthly(10), '2026-08-10');
    const tunes = rule(-2, 'Tunes', -1_699, monthly(9), '2026-08-09');
    const known = new Map([
      [-1, 'Streamy|out|1'],
      [-2, 'Tunes|out|1'],
    ]);
    const result = kept([streamy, tunes], [tx('2026-09-07', -1_599, 'Streamy')], known);
    expect(result).toContain('Tunes 2026-09-09'); // unpaid: still due
    expect(result).not.toContain('Streamy 2026-09-10'); // paid early: not again
  });

  test("REGRESSION: last week's paycheck posted a day late does not cancel next week's", () => {
    const weekly = rule(7, 'Acme Corp', 60_000, { kind: 'weekly', intervalWeeks: 1 }, '2026-08-07'); // Fridays
    const lateFriday = tx('2026-09-05', 60_000, 'Acme Corp'); // Fri Sep 4's pay, posted Saturday
    const history = [tx('2026-08-21', 60_000, 'Acme Corp'), tx('2026-08-28', 60_000, 'Acme Corp'), lateFriday];
    expect(kept([weekly], history)).toContain('Acme Corp 2026-09-11');
  });

  test('REGRESSION: a bill paid nine days early is not projected again on its due date', () => {
    // Phone due the 12th, paid early on the 3rd: detection anchors on the 12th, a future slot.
    const phone = rule(-1, 'Phone Co', -8_000, monthly(12), '2026-09-12');
    const history = [tx('2026-06-12', -8_000, 'Phone Co'), tx('2026-07-14', -8_000, 'Phone Co'), tx('2026-08-12', -8_000, 'Phone Co'), tx('2026-09-03', -8_000, 'Phone Co')];
    expect(kept([phone], history, proposalOf(phone, 'Phone Co'))).toEqual(['Phone Co 2026-10-12']);
  });

  test('one payment covers one occurrence, not two', () => {
    const a = rule(1, 'Phone Co', -8_000, monthly(10), '2026-01-10');
    const b = rule(2, 'Phone Co', -8_000, monthly(12), '2026-01-12');
    const history = ['2026-06', '2026-07', '2026-08'].flatMap((m) => [tx(`${m}-10`, -8_000, 'Phone Co'), tx(`${m}-12`, -8_000, 'Phone Co')]);
    const result = kept([a, b], [...history, tx('2026-09-07', -8_000, 'Phone Co')]);
    expect(result.filter((line) => line.endsWith('09-10') || line.endsWith('09-12'))).toHaveLength(1);
  });

  test('far-off occurrences are never touched, whatever has been paid', () => {
    const phone = rule(-1, 'Phone Co', -8_000, monthly(10), '2026-08-10');
    expect(kept([phone], [tx('2026-09-07', -8_000, 'Phone Co')], proposalOf(phone, 'Phone Co'))).toContain('Phone Co 2026-10-10');
  });

  test('a hand-made rule finds its payee by history, whatever the names', () => {
    // "Rent" by hand; the bank says "Acme Property Mgmt". The payments line up with the rule's dates.
    const rent = rule(3, 'Rent', -150_000, monthly(1), '2026-09-20');
    const history = ['2026-06-01', '2026-07-01', '2026-07-31'].map((date) => tx(date, -150_000, 'Acme Property Mgmt'));
    const earlyForOctober = tx('2026-09-30', -150_000, 'Acme Property Mgmt');
    const matcher = createPaymentMatcher({ rules: [rent], transactions: nameTransactions([...history, earlyForOctober]), today: '2026-09-30' });
    expect(matcher.seriesOf(3)).toBe('Acme Property Mgmt|out|1');
    const october = expandOccurrences([rent], [], '2026-10-01', '2026-10-01');
    expect(matcher.reconcile(october)).toEqual([]);
  });
});

describe('linking saved rules to their payee', () => {
  test('needs two lined-up payments, or one with a matching name', () => {
    const gym = rule(1, 'Gym', -4_000, monthly(5), '2026-01-05');
    const one = nameTransactions([tx('2026-08-05', -4_000, 'Fitness World')]);
    expect(linkRulesToSeries([gym], one, TODAY).size).toBe(0);
    const two = nameTransactions([tx('2026-07-05', -4_000, 'Fitness World'), tx('2026-08-05', -4_000, 'Fitness World')]);
    expect(linkRulesToSeries([gym], two, TODAY).get(1)).toBe('Fitness World|out|1');
    const named = nameTransactions([tx('2026-08-06', -4_100, 'Gym Co')]);
    expect(linkRulesToSeries([gym], named, TODAY).get(1)).toBe('Gym Co|out|1');
  });

  test('prefers the payee whose name also matches when two line up', () => {
    const insurance = rule(1, 'Car Insurance', -12_000, monthly(10), '2026-01-10');
    const rows = nameTransactions(
      ['2026-06-10', '2026-07-10', '2026-08-10'].flatMap((date) => [tx(date, -12_000, 'Some Store'), tx(date, -12_000, 'Acme Car Insurance')]),
    );
    expect(linkRulesToSeries([insurance], rows, TODAY).get(1)).toBe('Acme Car Insurance|out|1');
  });

  /** A store shopped at every other day, for anything from $18 to $25: some purchase is near any date, at about any small bill's size. */
  const busyStore = () => {
    const rows: EnrichedTransaction[] = [];
    for (let day = 0; day < 180; day += 2) rows.push(tx(addDaysISO(TODAY, -day), -(1_800 + ((day * 37) % 700)), 'Northwind Market'));
    return rows;
  };

  test('REGRESSION: a store shopped at all the time never stands for a bill — size alone is not a payee', () => {
    // A rule with no history of its own: before, the store lined up with every month and took the rule.
    const gym = rule(1, 'Gym', -2_140, monthly(5), '2026-01-05');
    expect(linkRulesToSeries([gym], nameTransactions(busyStore()), TODAY).size).toBe(0);
  });

  test('REGRESSION: the bill’s own payee wins over a busy store, and a renamed payee links to its current name', () => {
    // The bank's name for it changed in June: neither name lines up with as many months as the store does.
    const chat = rule(1, 'Chat Service', -2_140, monthly(5), '2026-08-05');
    const own = [
      ...['2026-03-05', '2026-04-05', '2026-05-05'].map((date) => tx(date, -2_140, 'Chat Service')),
      ...['2026-06-05', '2026-07-05', '2026-08-05', '2026-09-05'].map((date) => tx(date, -2_140, 'Acme Chat Service')),
    ];
    expect(linkRulesToSeries([chat], nameTransactions([...busyStore(), ...own]), TODAY).get(1)).toBe('Acme Chat Service|out|1');
  });

  test('REGRESSION: a bill whose price changed is still found by its name, not by a busy store that happens to fit the old price', () => {
    const streaming = rule(1, 'Streaming Co', -1_997, monthly(28), '2025-07-28');
    const own = ['2026-06-25', '2026-07-25', '2026-08-25'].map((date) => tx(date, -962, 'Streaming Co'));
    expect(linkRulesToSeries([streaming], nameTransactions([...busyStore(), ...own]), TODAY).get(1)).toBe('Streaming Co|out|1');
  });

  test('REGRESSION: the closest name wins — two utilities that share "Energy" are not one payee', () => {
    // The gas bill went up past the rule's size, so only names are left to go on; the electric bill was paid more recently.
    const gas = rule(1, 'Fabrikam Energy', -6_700, monthly(5), '2026-01-05');
    const rows = ['2026-06', '2026-07', '2026-08'].flatMap((month) => [tx(`${month}-05`, -8_800, 'Fabrikam Energy'), tx(`${month}-12`, -45_100, 'Contoso Energy')]);
    expect(linkRulesToSeries([gas], nameTransactions(rows), TODAY).get(1)).toBe('Fabrikam Energy|out|1');
    // Lined up by size too, the closer name still wins.
    const cheap = rule(2, 'Fabrikam Energy', -8_800, monthly(10), '2026-01-10');
    const near = ['2026-06', '2026-07', '2026-08'].flatMap((month) => [tx(`${month}-09`, -8_800, 'Fabrikam Energy'), tx(`${month}-12`, -9_000, 'Contoso Energy')]);
    expect(linkRulesToSeries([cheap], nameTransactions(near), TODAY).get(2)).toBe('Fabrikam Energy|out|1');
  });

  test('a payee with a different name still stands for the rule when it is paid like a bill: once a cycle, the same amount', () => {
    const rent = rule(1, 'Rent', -2_000, monthly(1), '2026-01-01');
    const landlord = ['2026-06-01', '2026-07-01', '2026-08-01', '2026-09-01'].map((date) => tx(date, -2_000, 'Contoso Property'));
    expect(linkRulesToSeries([rent], nameTransactions([...busyStore(), ...landlord]), TODAY).get(1)).toBe('Contoso Property|out|1');
    // Paid through a payment app used for much else: the exact amount, every month, is what says it's the rent.
    const app = [...landlord.map((row) => ({ ...row, id: nextId++, merchant: 'Payment App' })), ...busyStore().map((row) => ({ ...row, id: nextId++, merchant: 'Payment App' }))];
    expect(linkRulesToSeries([rent], nameTransactions(app), TODAY).get(1)).toBe('Payment App|out|1');
  });

  test('keys match the detection series format', () => {
    const [row] = nameTransactions([tx('2026-08-06', -4_100, 'Gym Co', 4)]);
    expect(seriesKeyOf(row!)).toBe('Gym Co|out|4');
  });
});

describe('names', () => {
  test('share a real word, never a channel word', () => {
    expect(namesOverlap('Verizon Wireless', 'VERIZON WRLS PMT')).toBe(true);
    expect(namesOverlap('Rent', 'Acme Property Mgmt')).toBe(false);
    expect(namesOverlap('Card payment', 'DEBIT CARD PAYMENT ONLINE')).toBe(false);
    // A name with no word of three letters still matches itself (a saved proposal carries the payee's name).
    expect(namesOverlap('AT&T', 'at&t ')).toBe(true);
    expect(namesOverlap('', '')).toBe(false);
  });
});
