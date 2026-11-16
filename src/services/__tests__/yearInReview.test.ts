import { describe, expect, test } from 'vitest';
import type { AiAggregates, NetWorthPoint } from '../../types';
import { buildYearInReview, previousPeriod, yearPeriod, yearsWithHistory } from '../yearInReview';

const TODAY = '2026-09-24';

const totals = (patch: Partial<AiAggregates> = {}): AiAggregates => ({
  periodStart: '2026-01-01', periodEnd: TODAY, transactionCount: 40, incomeCents: 4_000_000, spendingCents: 3_100_000, netCents: 900_000,
  internalTransferCents: 500_000, feesCents: 4_200, uncategorizedCount: 0,
  byCategory: [
    { category: 'Housing', spentCents: 1_400_000, incomeCents: 0, count: 9 },
    { category: 'Groceries', spentCents: 700_000, incomeCents: 0, count: 60 },
    { category: 'Dining', spentCents: 300_000, incomeCents: 0, count: 45 },
    { category: 'Income', spentCents: 0, incomeCents: 4_000_000, count: 18 },
    ...Array.from({ length: 7 }, (_, i) => ({ category: `Other ${i}`, spentCents: 100_000, incomeCents: 0, count: 3 })),
  ],
  byMonth: [
    { month: '2026-06', incomeCents: 450_000, spendingCents: 300_000 },
    { month: '2026-07', incomeCents: 450_000, spendingCents: 520_000 },
    { month: '2026-08', incomeCents: 500_000, spendingCents: 310_000 },
    { month: '2026-09', incomeCents: 900_000, spendingCents: 100_000 },
  ],
  topMerchants: Array.from({ length: 7 }, (_, i) => ({ merchant: `Store ${i}`, category: 'Groceries', spentCents: 90_000 - i * 1_000, count: 10 - i })),
  recurring: [],
  largest: Array.from({ length: 5 }, (_, i) => ({ date: `2026-0${i + 1}-15`, merchant: `Big ${i}`, category: 'Shopping', amountCents: -(200_000 - i * 10_000) })),
  ...patch,
});
const before = totals({ periodStart: '2025-01-01', periodEnd: '2025-09-24', incomeCents: 3_800_000, spendingCents: 3_300_000, byCategory: [
  { category: 'Housing', spentCents: 1_400_050, incomeCents: 0, count: 9 },
  { category: 'Groceries', spentCents: 900_000, incomeCents: 0, count: 70 },
] });
const point = (month: string, netCents: number, owedCents: number, complete = true): NetWorthPoint => ({ month, ownedCents: netCents + owedCents, owedCents, netCents, balanceCents: {}, complete });
/** History from January 2025 on, every account counted. */
const worth = [point('2025-01', 100_000, 900_000), point('2025-12', 500_000, 800_000), point('2026-08', 1_200_000, 650_000), point('2026-09', 1_400_000, 600_000)];

describe('the stretch a year covers', () => {
  test('a past year is all of it; this year runs through today', () => {
    expect(yearPeriod(2025, TODAY)).toEqual({ start: '2025-01-01', end: '2025-12-31', partial: false });
    expect(yearPeriod(2026, TODAY)).toEqual({ start: '2026-01-01', end: TODAY, partial: true });
    expect(yearPeriod(2026, '2026-12-31')).toEqual({ start: '2026-01-01', end: '2026-12-31', partial: false });
  });

  test('the same stretch a year earlier — Feb 29 falls back a day', () => {
    expect(previousPeriod({ start: '2026-01-01', end: TODAY })).toEqual({ start: '2025-01-01', end: '2025-09-24' });
    expect(previousPeriod({ start: '2028-01-01', end: '2028-02-29' })).toEqual({ start: '2027-01-01', end: '2027-02-28' });
    expect(previousPeriod({ start: '2029-01-01', end: '2029-02-28' })).toEqual({ start: '2028-01-01', end: '2028-02-28' });
  });

  test('the years there is history for, newest first', () => {
    expect(yearsWithHistory(worth, TODAY)).toEqual([2026, 2025]);
    expect(yearsWithHistory([], TODAY)).toEqual([2026]);
  });
});

describe('buildYearInReview', () => {
  const review = buildYearInReview({ year: 2026, today: TODAY, totals: totals(), before, worth });

  test('the totals are the summary’s own, and kept is what came in less what went out', () => {
    expect(review).toMatchObject({ year: 2026, partial: true, periodEnd: TODAY, hasData: true, incomeCents: 4_000_000, spendingCents: 3_100_000, keptCents: 900_000, feesCents: 4_200 });
    expect(review.keptShare).toBeCloseTo(22.5);
    expect(review.before).toEqual({ incomeCents: 3_800_000, spendingCents: 3_300_000, keptCents: 500_000 });
  });

  test('the biggest categories with the year before beside each; the listed ones and the rest add up to all spending', () => {
    expect(review.categories).toHaveLength(8);
    expect(review.categories.slice(0, 3)).toEqual([
      { category: 'Housing', spentCents: 1_400_000, beforeCents: 1_400_050 },
      { category: 'Groceries', spentCents: 700_000, beforeCents: 900_000 },
      { category: 'Dining', spentCents: 300_000, beforeCents: 0 },
    ]);
    // Income is not somewhere money went.
    expect(review.categories.some((row) => row.category === 'Income')).toBe(false);
    expect(review.categories.reduce((sum, row) => sum + row.spentCents, 0) + review.restCents).toBe(review.spendingCents);
  });

  test('the months, with the best and the dearest among whole months only', () => {
    expect(review.months.map((month) => month.keptCents)).toEqual([150_000, -70_000, 190_000, 800_000]);
    // September is still under way: its big number is not "the best month".
    expect(review.bestMonth).toEqual({ month: '2026-08', keptCents: 190_000 });
    expect(review.dearestMonth).toEqual({ month: '2026-07', spendingCents: 520_000 });
  });

  test('five stores, three purchases, as the summary ranks them', () => {
    expect(review.stores.map((store) => store.merchant)).toEqual(['Store 0', 'Store 1', 'Store 2', 'Store 3', 'Store 4']);
    expect(review.purchases).toEqual([
      { date: '2026-01-15', merchant: 'Big 0', cents: 200_000 },
      { date: '2026-02-15', merchant: 'Big 1', cents: 190_000 },
      { date: '2026-03-15', merchant: 'Big 2', cents: 180_000 },
    ]);
  });

  test('net worth and debt from the end of the December before to this month', () => {
    expect(review.worth).toEqual({ fromMonth: '2025-12', toMonth: '2026-09', netStartCents: 500_000, netEndCents: 1_400_000, owedStartCents: 800_000, owedEndCents: 600_000 });
  });

  test('a comparison the history can’t support is left out, not guessed', () => {
    // History starts in June 2025: the same days of 2025 are only partly there.
    const short = [point('2025-06', 100_000, 900_000), point('2025-12', 500_000, 800_000), point('2026-09', 1_400_000, 600_000)];
    const partial = buildYearInReview({ year: 2026, today: TODAY, totals: totals(), before, worth: short });
    expect(partial.before).toBeUndefined();
    expect(partial.categories[0]).toEqual({ category: 'Housing', spentCents: 1_400_000 });
    // The December before counted every account, so the net worth line still stands.
    expect(partial.worth).toBeDefined();

    // An account connected in 2026: December 2025 left it out, so no change is stated.
    const late = [point('2025-01', 100_000, 900_000), point('2025-12', 500_000, 800_000, false), point('2026-09', 1_400_000, 600_000)];
    expect(buildYearInReview({ year: 2026, today: TODAY, totals: totals(), before, worth: late }).worth).toBeUndefined();
    // Nothing happened the year before: nothing to compare with.
    expect(buildYearInReview({ year: 2026, today: TODAY, totals: totals(), before: totals({ transactionCount: 0 }), worth }).before).toBeUndefined();
  });

  test('a finished year ends in December; a year with nothing in it says so', () => {
    const full = buildYearInReview({ year: 2025, today: TODAY, totals: totals({ byMonth: [] }), before: null, worth });
    expect(full).toMatchObject({ partial: false, periodEnd: '2025-12-31' });
    // No December 2024 in the history.
    expect(full.worth).toBeUndefined();
    expect(buildYearInReview({ year: 2026, today: TODAY, totals: totals({ transactionCount: 0, incomeCents: 0, spendingCents: 0, byCategory: [], byMonth: [], topMerchants: [], largest: [] }), before: null, worth })).toMatchObject({
      hasData: false, keptCents: 0, categories: [], months: [], stores: [], purchases: [],
    });
  });

  test('more went out than came in: kept is negative, and there is no share of nothing', () => {
    const over = buildYearInReview({ year: 2026, today: TODAY, totals: totals({ incomeCents: 0, spendingCents: 50_000 }), before: null, worth });
    expect(over.keptCents).toBe(-50_000);
    expect(over.keptShare).toBeUndefined();
  });
});
