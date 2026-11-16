import type { ISODate, ReportPeriod } from '../types';
import { addDaysISO, addMonthsISO, formatMonthYear, monthEndISO, monthStartISO } from './dateUtils';

const MONTHS_BACK = 12;
const TRAILING = [
  { days: 30, label: 'Last 30 days' },
  { days: 90, label: 'Last 90 days' },
  { days: 182, label: 'Last 6 months' },
  { days: 365, label: 'Last 12 months' },
];

/**
 * The periods a report can cover: calendar months (this month so far, then
 * the previous eleven, each whole) and trailing windows ending today.
 * A month never runs past today — a report is about what has happened.
 */
export function reportPeriods(today: ISODate): ReportPeriod[] {
  const thisMonth = monthStartISO(today);
  const months: ReportPeriod[] = Array.from({ length: MONTHS_BACK }, (_, back) => {
    const periodStart = addMonthsISO(thisMonth, -back);
    const monthEnd = monthEndISO(periodStart);
    return {
      id: `month:${periodStart.slice(0, 7)}`,
      group: 'month',
      label: back === 0 ? `${formatMonthYear(periodStart)} (so far)` : formatMonthYear(periodStart),
      periodStart,
      periodEnd: monthEnd > today ? today : monthEnd,
    };
  });
  const trailing: ReportPeriod[] = TRAILING.map(({ days, label }) => ({
    id: `trailing:${days}`,
    group: 'trailing',
    label,
    periodStart: addDaysISO(today, -days),
    periodEnd: today,
  }));
  return [...months, ...trailing];
}
