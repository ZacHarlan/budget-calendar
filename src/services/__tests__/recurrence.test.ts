import { describe, expect, test } from 'vitest';
import type { RecurringException, RecurringRule } from '../../types';
import { expandOccurrences, expandRuleDates, projectFutureOccurrences } from '../recurrence';

function rule(overrides: Partial<RecurringRule>): RecurringRule {
  return {
    id: 1,
    accountId: 1,
    description: 'Test rule',
    amountCents: -5000,
    frequency: { kind: 'monthlyDay', day: 1 },
    startDate: '2026-01-01',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('expandRuleDates — weekly / biweekly', () => {
  test('biweekly occurrences cross a year boundary on the anchor weekday', () => {
    const r = rule({
      frequency: { kind: 'weekly', intervalWeeks: 2 },
      startDate: '2025-12-19', // Friday
    });
    expect(expandRuleDates(r, '2025-12-01', '2026-01-31')).toEqual([
      '2025-12-19',
      '2026-01-02',
      '2026-01-16',
      '2026-01-30',
    ]);
  });

  test('weekly starts at the rule start date, not the range start', () => {
    const r = rule({ frequency: { kind: 'weekly', intervalWeeks: 1 }, startDate: '2026-07-15' });
    expect(expandRuleDates(r, '2026-07-01', '2026-07-31')).toEqual([
      '2026-07-15',
      '2026-07-22',
      '2026-07-29',
    ]);
  });

  test('biweekly phase is preserved when the range starts between occurrences', () => {
    const r = rule({ frequency: { kind: 'weekly', intervalWeeks: 2 }, startDate: '2026-01-02' });
    // 2026-01-02 + 14n → Jan 2, 16, 30, Feb 13, 27 …
    expect(expandRuleDates(r, '2026-02-01', '2026-02-28')).toEqual(['2026-02-13', '2026-02-27']);
  });

  test('end date stops the series', () => {
    const r = rule({
      frequency: { kind: 'weekly', intervalWeeks: 1 },
      startDate: '2026-07-01',
      endDate: '2026-07-15',
    });
    expect(expandRuleDates(r, '2026-07-01', '2026-07-31')).toEqual([
      '2026-07-01',
      '2026-07-08',
      '2026-07-15',
    ]);
  });
});

describe('expandRuleDates — monthly day N with clamping', () => {
  test('day 31 clamps to the last day of shorter months (non-leap year)', () => {
    const r = rule({ frequency: { kind: 'monthlyDay', day: 31 }, startDate: '2026-01-01' });
    expect(expandRuleDates(r, '2026-01-01', '2026-04-30')).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
    ]);
  });

  test('day 31 clamps to Feb 29 in a leap year', () => {
    const r = rule({ frequency: { kind: 'monthlyDay', day: 31 }, startDate: '2024-01-01' });
    expect(expandRuleDates(r, '2024-02-01', '2024-02-29')).toEqual(['2024-02-29']);
  });

  test('day 15 is unaffected by month length', () => {
    const r = rule({ frequency: { kind: 'monthlyDay', day: 15 }, startDate: '2026-01-01' });
    expect(expandRuleDates(r, '2026-01-01', '2026-03-31')).toEqual([
      '2026-01-15',
      '2026-02-15',
      '2026-03-15',
    ]);
  });
});

describe('expandRuleDates — semi-monthly', () => {
  test('two chosen days per month, clamped independently', () => {
    const r = rule({ frequency: { kind: 'semimonthly', days: [15, 31] }, startDate: '2026-01-01' });
    expect(expandRuleDates(r, '2026-02-01', '2026-03-31')).toEqual([
      '2026-02-15',
      '2026-02-28',
      '2026-03-15',
      '2026-03-31',
    ]);
  });

  test('unsorted day pair is normalized', () => {
    const r = rule({ frequency: { kind: 'semimonthly', days: [20, 5] }, startDate: '2026-07-01' });
    expect(expandRuleDates(r, '2026-07-01', '2026-07-31')).toEqual(['2026-07-05', '2026-07-20']);
  });

  test('rule start mid-month drops the earlier day of that month', () => {
    const r = rule({ frequency: { kind: 'semimonthly', days: [1, 15] }, startDate: '2026-07-10' });
    expect(expandRuleDates(r, '2026-07-01', '2026-08-31')).toEqual([
      '2026-07-15',
      '2026-08-01',
      '2026-08-15',
    ]);
  });
});

describe('expandRuleDates — monthly Nth weekday', () => {
  test('third Friday of July 2026 is the 17th', () => {
    const r = rule({
      frequency: { kind: 'monthlyNthWeekday', nth: 3, weekday: 5 },
      startDate: '2026-01-01',
    });
    expect(expandRuleDates(r, '2026-07-01', '2026-07-31')).toEqual(['2026-07-17']);
  });

  test('first Sunday can be the 1st of the month', () => {
    const r = rule({
      frequency: { kind: 'monthlyNthWeekday', nth: 1, weekday: 0 },
      startDate: '2026-01-01',
    });
    expect(expandRuleDates(r, '2026-03-01', '2026-03-31')).toEqual(['2026-03-01']);
  });

  test('last Monday of February 2026 is the 23rd', () => {
    const r = rule({
      frequency: { kind: 'monthlyNthWeekday', nth: 'last', weekday: 1 },
      startDate: '2026-01-01',
    });
    expect(expandRuleDates(r, '2026-02-01', '2026-02-28')).toEqual(['2026-02-23']);
  });
});

describe('expandOccurrences — exceptions', () => {
  const baseRule = rule({ frequency: { kind: 'monthlyDay', day: 10 }, startDate: '2026-01-01' });

  test('skip exception removes exactly one occurrence', () => {
    const exceptions: RecurringException[] = [
      { ruleId: 1, originalDate: '2026-07-10', kind: 'skip' },
    ];
    const dates = expandOccurrences([baseRule], exceptions, '2026-06-01', '2026-08-31').map((o) => o.date);
    expect(dates).toEqual(['2026-06-10', '2026-08-10']);
  });

  test('override replaces fields for one occurrence without touching others', () => {
    const exceptions: RecurringException[] = [
      {
        ruleId: 1,
        originalDate: '2026-07-10',
        kind: 'override',
        override: { date: '2026-07-12', description: 'Moved bill', amountCents: -7500 },
      },
    ];
    const occurrences = expandOccurrences([baseRule], exceptions, '2026-07-01', '2026-07-31');
    expect(occurrences).toHaveLength(1);
    expect(occurrences[0]).toMatchObject({
      date: '2026-07-12',
      originalDate: '2026-07-10',
      description: 'Moved bill',
      amountCents: -7500,
      isOverride: true,
    });
  });

  test('override can move an occurrence into the range from an adjacent month', () => {
    const exceptions: RecurringException[] = [
      {
        ruleId: 1,
        originalDate: '2026-07-31',
        kind: 'override',
        override: { date: '2026-08-02', description: 'Late July bill', amountCents: -5000 },
      },
    ];
    const endOfJulyRule = rule({ frequency: { kind: 'monthlyDay', day: 31 }, startDate: '2026-01-01' });
    const occurrences = expandOccurrences([endOfJulyRule], exceptions, '2026-08-01', '2026-08-31');
    const moved = occurrences.find((o) => o.originalDate === '2026-07-31');
    expect(moved?.date).toBe('2026-08-02');
    // The regular August 31 occurrence still exists.
    expect(occurrences.some((o) => o.date === '2026-08-31')).toBe(true);
  });

  test('exceptions for one rule never affect another rule', () => {
    const otherRule = rule({ id: 2, frequency: { kind: 'monthlyDay', day: 10 } });
    const exceptions: RecurringException[] = [
      { ruleId: 1, originalDate: '2026-07-10', kind: 'skip' },
    ];
    const occurrences = expandOccurrences([baseRule, otherRule], exceptions, '2026-07-01', '2026-07-31');
    expect(occurrences.map((o) => o.ruleId)).toEqual([2]);
  });
});

describe('projectFutureOccurrences', () => {
  test('only projects strictly after today (posted days are never double-counted)', () => {
    const r = rule({ frequency: { kind: 'monthlyDay', day: 13 }, startDate: '2026-01-01' });
    const dates = projectFutureOccurrences([r], [], '2026-07-13', '2026-07-01', '2026-09-30').map((o) => o.date);
    expect(dates).toEqual(['2026-08-13', '2026-09-13']);
  });

  test('projects at least 24 months forward when asked', () => {
    const r = rule({ frequency: { kind: 'monthlyDay', day: 1 }, startDate: '2026-01-01' });
    const occurrences = projectFutureOccurrences([r], [], '2026-07-13', '2026-07-14', '2028-07-31');
    expect(occurrences).toHaveLength(24); // Aug 2026 … Jul 2028
    expect(occurrences.at(-1)?.date).toBe('2028-07-01');
  });
});

describe('everyNMonths (quarterly, twice a year, yearly)', () => {
  const rule = (months: 2 | 3 | 6 | 12, day: number, startDate: string): RecurringRule => ({
    id: 99, accountId: 1, description: 'Renewal', amountCents: -30_000, frequency: { kind: 'everyNMonths', months, day }, startDate, createdAt: '',
  });

  test('quarterly stays in phase with the start month', () => {
    expect(expandRuleDates(rule(3, 15, '2026-03-15'), '2026-01-01', '2027-03-31')).toEqual([
      '2026-03-15', '2026-06-15', '2026-09-15', '2026-12-15', '2027-03-15',
    ]);
  });

  test('yearly lands once a year, crossing the year boundary', () => {
    expect(expandRuleDates(rule(12, 1, '2025-11-01'), '2025-01-01', '2028-12-31')).toEqual(['2025-11-01', '2026-11-01', '2027-11-01', '2028-11-01']);
  });

  test('a day that a month lacks falls on its last day, like monthly rules', () => {
    expect(expandRuleDates(rule(6, 31, '2026-08-31'), '2026-08-01', '2027-03-31')).toEqual(['2026-08-31', '2027-02-28']);
  });

  test('a window that starts mid-cycle still finds the right months', () => {
    expect(expandRuleDates(rule(3, 10, '2026-01-10'), '2026-05-01', '2026-12-31')).toEqual(['2026-07-10', '2026-10-10']);
  });
});
