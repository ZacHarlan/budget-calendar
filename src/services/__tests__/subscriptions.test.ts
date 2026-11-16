import { describe, expect, test } from 'vitest';
import type { EnrichedTransaction } from '../../types';
import { addMonthsISO } from '../dateUtils';
import { knownServiceOf } from '../knownServices';
import { findSubscriptions } from '../subscriptions';

// Fixed dates throughout: the function takes "today", so nothing here depends on the real calendar.
let nextId = 1;
const charge = (date: string, cents: number, merchant: string, options: { accountId?: number; category?: string } = {}): EnrichedTransaction => ({
  id: nextId++,
  accountId: options.accountId ?? 1,
  date,
  description: merchant.toUpperCase(),
  amountCents: -cents,
  source: 'simplefin',
  createdAt: '',
  merchant,
  effectiveCategory: options.category ?? 'Subscriptions & Streaming',
});
const monthly = (merchant: string, cents: number, from: string, count: number, options?: { accountId?: number; category?: string }) =>
  Array.from({ length: count }, (_, i) => charge(addMonthsISO(from, i), cents, merchant, options));

describe('findSubscriptions — price rises', () => {
  test('the first dearer charge on the usual day is a price rise — news for 60 days, then history', () => {
    const rows = [...monthly('Streamly', 899, '2025-09-12', 6), charge('2026-03-12', 1_049, 'Streamly')];
    const found = findSubscriptions(rows, '2026-03-20');
    expect(found.subscriptions).toEqual([
      expect.objectContaining({ name: 'Streamly', amountCents: 1_049, cadenceLabel: 'monthly', active: true, firstDate: '2025-09-12', chargeCount: 7 }),
    ]);
    const [change] = found.subscriptions[0]!.changes;
    expect(change).toEqual({ key: 'price|Streamly|out|1|2026-03-12|1049', date: '2026-03-12', fromCents: 899, toCents: 1_049 });
    expect(found.increases).toEqual([{ subscription: found.subscriptions[0], change }]);

    const later = findSubscriptions([...rows, ...monthly('Streamly', 1_049, '2026-04-12', 2)], '2026-05-20');
    expect(later.subscriptions[0]!.changes).toEqual([change]);
    expect(later.increases).toEqual([]);
  });

  test('a cheaper price is history, not news', () => {
    const found = findSubscriptions([...monthly('Streamly', 1_049, '2025-09-12', 6), charge('2026-03-12', 899, 'Streamly')], '2026-03-20');
    expect(found.subscriptions[0]!.changes).toEqual([expect.objectContaining({ fromCents: 1_049, toCents: 899 })]);
    expect(found.increases).toEqual([]);
  });

  test('another price in between, with the usual one carrying on, is a one-off purchase', () => {
    const rows = [...monthly('Streamly', 899, '2025-09-12', 7), charge('2026-01-11', 1_099, 'Streamly')];
    const found = findSubscriptions(rows, '2026-03-20');
    expect(found.subscriptions).toEqual([expect.objectContaining({ amountCents: 899, changes: [] })]);
    expect(found.increases).toEqual([]);
  });

  test('a much dearer single charge waits for a second one on the rhythm before it counts', () => {
    const steady = monthly('Streamly', 899, '2025-09-12', 6);
    const once = findSubscriptions([...steady, charge('2026-03-12', 2_400, 'Streamly')], '2026-03-20');
    expect(once.subscriptions[0]!.amountCents).toBe(899);
    expect(once.increases).toEqual([]);

    const twice = findSubscriptions([...steady, charge('2026-03-12', 2_400, 'Streamly'), charge('2026-04-12', 2_400, 'Streamly')], '2026-04-20');
    expect(twice.increases).toEqual([
      expect.objectContaining({ change: expect.objectContaining({ date: '2026-03-12', fromCents: 899, toCents: 2_400 }) }),
    ]);
  });

  test('yearly plans count on two renewals, and their rise too', () => {
    const rows = [charge('2024-05-02', 60_000, 'Acme Insurance', { category: 'Insurance' }), charge('2025-05-01', 60_000, 'Acme Insurance', { category: 'Insurance' })];
    const found = findSubscriptions([...rows, charge('2026-05-03', 69_000, 'Acme Insurance', { category: 'Insurance' })], '2026-05-10');
    expect(found.subscriptions).toEqual([expect.objectContaining({ cadenceLabel: 'yearly', amountCents: 69_000, monthlyCents: 5_750 })]);
    expect(found.increases).toHaveLength(1);
  });

  test('tax wobbling a cent or two is the same price', () => {
    const rows = [1_001, 1_000, 1_002, 1_000, 1_001].map((cents, i) => charge(addMonthsISO('2025-11-03', i), cents, 'Phone Co', { category: 'Phone & Internet' }));
    const found = findSubscriptions(rows, '2026-03-10');
    expect(found.subscriptions).toEqual([expect.objectContaining({ changes: [], chargeCount: 5 })]);
  });
});

describe('findSubscriptions — what is and is not a subscription', () => {
  test('the same price years apart is a new subscription, not the old one resumed', () => {
    const found = findSubscriptions([...monthly('Streamly', 899, '2022-01-05', 8), ...monthly('Streamly', 899, '2025-12-05', 4)], '2026-03-20');
    expect(found.subscriptions.map((s) => [s.firstDate, s.active])).toEqual([
      ['2025-12-05', true],
      ['2022-01-05', false],
    ]);
  });

  test('a subscription silent for longer than its rhythm allows has stopped', () => {
    const found = findSubscriptions(monthly('Streamly', 899, '2025-01-05', 6), '2026-03-20');
    expect(found.subscriptions).toEqual([expect.objectContaining({ active: false })]);
  });

  test('every 2 weeks counts; a weekly class does not', () => {
    const every2 = ['2026-01-03', '2026-01-17', '2026-01-31', '2026-02-14', '2026-02-28', '2026-03-14'].map((date) => charge(date, 1_500, 'Gym Co', { category: 'Fitness' }));
    expect(findSubscriptions(every2, '2026-03-20').subscriptions).toEqual([expect.objectContaining({ cadenceLabel: 'every 2 weeks', monthlyCents: 3_261 })]);
    const weekly = ['2026-03-02', '2026-03-09', '2026-03-16', '2026-02-23', '2026-02-16'].map((date) => charge(date, 2_000, 'Swim Club', { category: 'Fitness' }));
    expect(findSubscriptions(weekly, '2026-03-20').subscriptions).toEqual([]);
  });

  test('only subscription-like payees: a grocery total that repeats, or budget billing, is not one', () => {
    const rows = [
      ...monthly('Corner Grocer', 5_000, '2025-10-04', 5, { category: 'Groceries' }),
      ...monthly('City Power', 10_000, '2025-10-06', 4, { category: 'Utilities' }),
      charge('2026-02-06', 12_000, 'City Power', { category: 'Utilities' }),
      // A known name filed under everyday spending is a purchase there, not the membership.
      ...monthly('Walmart', 3_000, '2025-10-08', 5, { category: 'Groceries' }),
      ...monthly('Walmart+', 1_295, '2025-10-09', 5),
    ];
    const found = findSubscriptions(rows, '2026-03-01');
    expect(found.subscriptions.map((s) => s.name)).toEqual(['Walmart+']);
    expect(found.increases).toEqual([]);
  });

  test('money in and moves between accounts are never subscriptions', () => {
    const pay = monthly('Acme Corp', 1_000, '2025-10-01', 5).map((row) => ({ ...row, amountCents: 100_000 }));
    const transfers = monthly('Card payment', 25_000, '2025-10-02', 5, { category: 'Credit Card Payments' });
    expect(findSubscriptions([...pay, ...transfers], '2026-03-01').subscriptions).toEqual([]);
  });
});

describe('findSubscriptions — paying more than once', () => {
  test('two plans at one payee are two subscriptions: the same service billed twice', () => {
    const rows = [...monthly('Streamly', 899, '2025-10-05', 5), ...monthly('Streamly', 1_299, '2025-10-20', 5)];
    const found = findSubscriptions(rows, '2026-03-01');
    expect(found.subscriptions.map((s) => s.amountCents)).toEqual([1_299, 899]);
    expect(found.subscriptions.every((s) => s.changes.length === 0)).toBe(true);
    expect(found.overlaps).toEqual([expect.objectContaining({ kind: 'same-service', label: 'Streamly', monthlyCents: 2_198 })]);
  });

  test('the same plan bought twice — on one card the same week, or on two cards', () => {
    const sameCard = [...monthly('Streamly', 899, '2025-10-05', 5), ...monthly('Streamly', 899, '2025-10-06', 5)];
    expect(findSubscriptions(sameCard, '2026-03-01').overlaps).toEqual([expect.objectContaining({ kind: 'same-service', monthlyCents: 1_798 })]);
    const twoCards = [...monthly('Tidal', 1_099, '2025-10-05', 5), ...monthly('TIDAL.COM', 1_099, '2025-10-11', 5, { accountId: 2 })];
    const [overlap] = findSubscriptions(twoCards, '2026-03-01').overlaps;
    expect(overlap).toMatchObject({ kind: 'same-service', label: 'Tidal' });
    expect(overlap!.subscriptions.map((s) => s.accountId).sort()).toEqual([1, 2]);
  });

  test('several services of one kind are called out together; one of a kind is not', () => {
    const rows = [...monthly('Peacock', 799, '2025-10-03', 5), ...monthly('Paramount+', 1_199, '2025-10-14', 5), ...monthly('Tidal', 1_099, '2025-10-20', 5)];
    const found = findSubscriptions(rows, '2026-03-01');
    expect(found.overlaps).toEqual([
      expect.objectContaining({ kind: 'similar', label: 'video streaming services', monthlyCents: 1_998, key: 'overlap|kind|video|paramount@1,peacock@1' }),
    ]);
    expect(found.overlaps[0]!.subscriptions.map((s) => s.service?.name)).toEqual(['Paramount+', 'Peacock']);
  });

  test('a renamed payee is not a second subscription, and a stopped one is not an overlap', () => {
    const rows = [...monthly('Phone Co', 8_000, '2025-08-10', 6, { category: 'Phone & Internet' }), ...monthly('Phone Co Wireless', 8_000, '2026-02-10', 3, { category: 'Phone & Internet' })];
    const found = findSubscriptions(rows, '2026-04-15');
    expect(found.subscriptions.filter((s) => s.active).map((s) => s.name)).toEqual(['Phone Co Wireless']);
    expect(found.overlaps).toEqual([]);
  });
});

describe('findSubscriptions — cancelled', () => {
  const yearly = [charge('2024-11-23', 9_800, 'Walmart+'), charge('2025-11-23', 9_800, 'Walmart+')];

  test('REGRESSION: a yearly plan the user cancelled stops counting at once — not half a year after its renewal date', () => {
    // Without the user's word a yearly plan stays running until its renewal is long overdue.
    expect(findSubscriptions(yearly, '2026-10-18').subscriptions).toEqual([expect.objectContaining({ active: true })]);
    expect(findSubscriptions(yearly, '2027-04-01').subscriptions).toEqual([expect.objectContaining({ active: true })]);

    const key = findSubscriptions(yearly, '2026-10-18').subscriptions[0]!.key;
    const found = findSubscriptions(yearly, '2026-10-18', new Map([[key, '2026-10-18']]));
    expect(found.subscriptions).toEqual([expect.objectContaining({ key, active: false, cancelledOn: '2026-10-18' })]);
    expect(found.subscriptions[0]!.chargedAfterCancel).toBeUndefined();
    expect(found.chargedAfterCancelling).toEqual([]);
  });

  test('a cancelled one is no overlap and no price rise', () => {
    const rows = [...monthly('Streamly', 899, '2025-10-05', 5), ...monthly('Streamly', 1_299, '2025-10-20', 4), charge('2026-02-20', 1_499, 'Streamly'), charge('2026-03-20', 1_499, 'Streamly')];
    const before = findSubscriptions(rows, '2026-03-25');
    expect(before.overlaps).toHaveLength(1);
    expect(before.increases).toHaveLength(1);
    const dearer = before.subscriptions.find((s) => s.amountCents === 1_499)!;
    const after = findSubscriptions(rows, '2026-03-25', new Map([[dearer.key, '2026-03-24']]));
    expect(after.overlaps).toEqual([]);
    expect(after.increases).toEqual([]);
    expect(after.subscriptions.filter((s) => s.active).map((s) => s.amountCents)).toEqual([899]);
  });

  test('charged again after the day it was cancelled: running again, and said once per charge', () => {
    const rows = monthly('Streamly', 899, '2025-10-12', 5);
    const key = findSubscriptions(rows, '2026-02-20').subscriptions[0]!.key;
    const cancelled = new Map([[key, '2026-02-20']]);
    const later = findSubscriptions([...rows, charge('2026-03-12', 899, 'Streamly')], '2026-03-14', cancelled);
    const [subscription] = later.subscriptions;
    expect(subscription).toMatchObject({ active: true, cancelledOn: '2026-02-20', chargedAfterCancel: true, lastDate: '2026-03-12' });
    expect(later.chargedAfterCancelling).toEqual([{ subscription, key: `cancelled|${key}|2026-03-12` }]);
    const again = findSubscriptions([...rows, charge('2026-03-12', 899, 'Streamly'), charge('2026-04-12', 899, 'Streamly')], '2026-04-14', cancelled);
    expect(again.chargedAfterCancelling.map((each) => each.key)).toEqual([`cancelled|${key}|2026-04-12`]);
  });

  test('a charge posted within a few days of cancelling was made before it (banks post a day or more late)', () => {
    const rows = monthly('Streamly', 899, '2025-10-12', 5);
    const key = findSubscriptions(rows, '2026-03-10').subscriptions[0]!.key;
    const found = findSubscriptions([...rows, charge('2026-03-13', 899, 'Streamly')], '2026-03-14', new Map([[key, '2026-03-10']]));
    expect(found.subscriptions).toEqual([expect.objectContaining({ active: false, cancelledOn: '2026-03-10', lastDate: '2026-03-13' })]);
    expect(found.chargedAfterCancelling).toEqual([]);
  });

  test('the same price long after cancelling is a new subscription, not the cancelled one charging again', () => {
    const old = monthly('Streamly', 899, '2022-01-05', 8);
    const key = findSubscriptions(old, '2022-09-01').subscriptions[0]!.key;
    const found = findSubscriptions([...old, ...monthly('Streamly', 899, '2025-12-05', 4)], '2026-03-20', new Map([[key, '2022-09-01']]));
    expect(found.subscriptions.map((s) => [s.firstDate, s.active, s.cancelledOn])).toEqual([
      ['2025-12-05', true, undefined],
      ['2022-01-05', false, '2022-09-01'],
    ]);
    expect(found.chargedAfterCancelling).toEqual([]);
  });
});

describe('knownServiceOf', () => {
  test('the most specific name wins; unknown payees are not guessed', () => {
    expect(knownServiceOf(['YOUTUBE TV'])).toMatchObject({ id: 'youtube-tv', kind: 'video' });
    expect(knownServiceOf(['YouTube Music'])).toMatchObject({ id: 'youtube-music', kind: 'music' });
    expect(knownServiceOf(['Prime Video'])).toMatchObject({ kind: 'video' });
    expect(knownServiceOf(['AMAZON PRIME*AB12C'])).toMatchObject({ id: 'amazon-prime', kind: 'shopping' });
    expect(knownServiceOf(['Walmart+'])).toMatchObject({ id: 'walmart-plus' });
    expect(knownServiceOf(['PEACOCKTV.COM'])).toMatchObject({ id: 'peacock', kindLabel: 'video streaming services' });
    expect(knownServiceOf(['Northwind Streaming', undefined])).toBeUndefined();
    // Whole words only: a "maximum" is not Max.
    expect(knownServiceOf(['MAXIMUM STORAGE LLC'])).toBeUndefined();
  });
});
