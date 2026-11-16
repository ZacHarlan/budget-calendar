import { describe, expect, test } from 'vitest';
import { reportPeriods } from '../reportPeriods';

describe('reportPeriods', () => {
  const periods = reportPeriods('2026-09-21');
  const byId = (id: string) => periods.find((p) => p.id === id)!;

  test('this month runs only to today; earlier months are whole calendar months', () => {
    expect(byId('month:2026-09')).toMatchObject({ label: 'September 2026 (so far)', periodStart: '2026-09-01', periodEnd: '2026-09-21' });
    expect(byId('month:2026-08')).toMatchObject({ label: 'August 2026', periodStart: '2026-08-01', periodEnd: '2026-08-31' });
    expect(byId('month:2026-02')).toMatchObject({ periodStart: '2026-02-01', periodEnd: '2026-02-28' });
  });

  test('offers twelve months, newest first, crossing the year boundary', () => {
    const months = periods.filter((p) => p.group === 'month');
    expect(months).toHaveLength(12);
    expect(months[0]!.id).toBe('month:2026-09');
    expect(months.at(-1)!.id).toBe('month:2025-10');
  });

  test('trailing windows end today', () => {
    expect(byId('trailing:30')).toMatchObject({ label: 'Last 30 days', periodStart: '2026-08-22', periodEnd: '2026-09-21' });
    expect(byId('trailing:90')).toMatchObject({ periodStart: '2026-06-23', periodEnd: '2026-09-21' });
  });

  test('on the last day of a month, that month is complete', () => {
    expect(reportPeriods('2026-08-31').find((p) => p.id === 'month:2026-08')).toMatchObject({ periodEnd: '2026-08-31' });
  });
});
