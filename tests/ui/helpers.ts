import type { CalendarEntry, DayData, ISODate, Occurrence, Transaction } from '../../src/types';
import { eachDayISO, gridEndISO, gridStartISO } from '../../src/services/dateUtils';

let nextId = 1;

export function makeTransaction(date: ISODate, amountCents: number, description = 'Test tx'): Transaction {
  return {
    id: nextId++,
    accountId: 1,
    date,
    description,
    amountCents,
    source: 'manual',
    createdAt: '2026-07-01T00:00:00.000Z',
  };
}

export function makeOccurrence(date: ISODate, amountCents: number, description = 'Test occ'): Occurrence {
  return {
    ruleId: nextId++,
    accountId: 1,
    date,
    originalDate: date,
    description,
    amountCents,
    isOverride: false,
  };
}

/** Builds a full month grid of DayData with entries injected per date. */
export function makeWeeks(
  monthAnchor: ISODate,
  entriesByDate: Partial<Record<ISODate, CalendarEntry[]>> = {},
  balanceByDate: Partial<Record<ISODate, number>> = {},
): { days: DayData[]; weeks: DayData[][] } {
  const gridDates = eachDayISO(gridStartISO(monthAnchor), gridEndISO(monthAnchor));
  const days: DayData[] = gridDates.map((date, i) => {
    const entries = entriesByDate[date] ?? [];
    const netCents = entries.reduce(
      (sum, e) => sum + (e.kind === 'transaction' ? e.transaction.amountCents : e.occurrence.amountCents),
      0,
    );
    const previousDate = gridDates[i - 1];
    return {
      date,
      inMonth: date.slice(0, 7) === monthAnchor.slice(0, 7),
      entries,
      netCents,
      // Start balance = previous day's end balance, like the real service.
      startBalanceCents: previousDate ? (balanceByDate[previousDate] ?? 100_000) : 100_000,
      endBalanceCents: balanceByDate[date] ?? 100_000,
    };
  });
  const weeks: DayData[][] = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
  return { days, weeks };
}
