import { describe, expect, test } from 'vitest';
import { addDaysISO, addMonthsISO, dayIndex, daysBetween, eachDayISO, epochSecondsToISODate, formatMonthShort, fromISODate, gridEndISO, gridStartISO, isValidISODate, isoDateToEpochSeconds, isoFromDayIndex, isoWeek, monthEndISO, monthStartISO, toISODate } from '../dateUtils';

describe('ISO date round-trips', () => {
  test('toISODate(fromISODate(x)) is identity — no timezone drift', () => {
    for (const iso of ['2026-01-01', '2026-07-13', '2026-12-31', '2024-02-29']) {
      expect(toISODate(fromISODate(iso))).toBe(iso);
    }
  });

  test('isValidISODate accepts real dates and rejects malformed or impossible ones', () => {
    expect(isValidISODate('2026-07-13')).toBe(true);
    expect(isValidISODate('2026-02-30')).toBe(false);
    expect(isValidISODate('07/13/2026')).toBe(false);
    expect(isValidISODate('2026-7-3')).toBe(false);
  });
});

describe('arithmetic', () => {
  test('addDaysISO crosses month and year boundaries', () => {
    expect(addDaysISO('2026-01-31', 1)).toBe('2026-02-01');
    expect(addDaysISO('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysISO('2026-03-01', -1)).toBe('2026-02-28');
  });

  test('addMonthsISO clamps end-of-month', () => {
    expect(addMonthsISO('2026-01-31', 1)).toBe('2026-02-28');
  });

  test('daysBetween is signed', () => {
    expect(daysBetween('2026-07-01', '2026-07-13')).toBe(12);
    expect(daysBetween('2026-07-13', '2026-07-01')).toBe(-12);
  });
});

describe('calendar grid ranges', () => {
  test('July 2026 grid runs Sunday Jun 28 through Saturday Aug 1', () => {
    expect(monthStartISO('2026-07-13')).toBe('2026-07-01');
    expect(monthEndISO('2026-07-13')).toBe('2026-07-31');
    expect(gridStartISO('2026-07-13')).toBe('2026-06-28');
    expect(gridEndISO('2026-07-13')).toBe('2026-08-01');
  });

  test('eachDayISO is inclusive on both ends', () => {
    expect(eachDayISO('2026-07-30', '2026-08-02')).toEqual([
      '2026-07-30',
      '2026-07-31',
      '2026-08-01',
      '2026-08-02',
    ]);
  });
});

describe('bank epoch timestamps', () => {
  test('exact UTC midnight/noon is a date-only value: keeps its UTC date in any timezone', () => {
    expect(epochSecondsToISODate(Date.UTC(2026, 8, 10) / 1000)).toBe('2026-09-10');
    expect(epochSecondsToISODate(Date.UTC(2026, 8, 10, 12) / 1000)).toBe('2026-09-10');
  });

  test('any other instant takes the local calendar date', () => {
    const local = new Date(2026, 8, 10, 23, 30, 5);
    expect(epochSecondsToISODate(Math.floor(local.getTime() / 1000))).toBe('2026-09-10');
  });

  test('isoDateToEpochSeconds is local midnight and round-trips', () => {
    const epoch = isoDateToEpochSeconds('2026-09-10');
    expect(epoch).toBe(new Date(2026, 8, 10).getTime() / 1000);
    expect(toISODate(new Date(epoch * 1000))).toBe('2026-09-10');
  });
});

describe('day indexes and ISO weeks', () => {
  test('day arithmetic is exact across month, year and daylight-saving boundaries', () => {
    expect(daysBetween('2026-03-07', '2026-03-09')).toBe(2); // US spring-forward weekend
    expect(daysBetween('2026-10-31', '2026-11-02')).toBe(2); // fall-back weekend
    expect(addDaysISO('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysISO('2028-02-28', 1)).toBe('2028-02-29');
    expect(isoFromDayIndex(dayIndex('2026-09-24'))).toBe('2026-09-24');
  });

  test.each([
    ['2026-01-01', '2026-W01'],
    ['2026-09-28', '2026-W40'],
    ['2026-12-31', '2026-W53'],
    ['2027-01-01', '2026-W53'],
    ['2027-01-04', '2027-W01'],
  ])('%s is in ISO week %s', (date, week) => expect(isoWeek(date)).toBe(week));
});

describe('chart labels', () => {
  test("a month on an axis: Jan '27", () => {
    expect(formatMonthShort('2027-01-01')).toBe("Jan '27");
    expect(formatMonthShort('2029-10-31')).toBe("Oct '29");
  });
});
