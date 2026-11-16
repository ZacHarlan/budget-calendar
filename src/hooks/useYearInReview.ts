import { useEffect, useMemo, useState } from 'react';
import type { Account, AiAggregates, EnrichedTransaction, YearInReview } from '../types';
import { getAiSummary, listAccounts, listTransactionsThrough } from '../services/dataService';
import { todayISO } from '../services/dateUtils';
import { buildNetWorth } from '../services/netWorth';
import { buildYearInReview, previousPeriod, yearPeriod, yearsWithHistory } from '../services/yearInReview';
import { useDataVersion } from './useDataVersion';

/**
 * Reports → Year in review: a year's totals from the live Reports summary
 * (never the model), the same stretch a year earlier, and the net worth
 * months. Every account, like Net worth. Opens on this year.
 */
export function useYearInReview(): {
  loading: boolean;
  error: string | null;
  /** Years there is history for, newest first. */
  years: number[];
  year: number;
  setYear: (year: number) => void;
  review: YearInReview | null;
} {
  const version = useDataVersion();
  const today = todayISO();
  const [year, setYear] = useState(Number(today.slice(0, 4)));
  const [history, setHistory] = useState<{ accounts: Account[]; transactions: EnrichedTransaction[] } | null>(null);
  const [totals, setTotals] = useState<{ year: number; totals: AiAggregates; before: AiAggregates } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([listAccounts(), listTransactionsThrough(today)])
      .then(([accounts, transactions]) => !cancelled && setHistory({ accounts, transactions }))
      .catch((caught: unknown) => !cancelled && setError(caught instanceof Error ? caught.message : 'Could not load your accounts.'));
    return () => {
      cancelled = true;
    };
  }, [today, version]);

  useEffect(() => {
    let cancelled = false;
    const period = yearPeriod(year, today);
    const earlier = previousPeriod(period);
    Promise.all([getAiSummary(period.start, period.end), getAiSummary(earlier.start, earlier.end)])
      .then(([current, before]) => {
        if (cancelled) return;
        setTotals({ year, totals: current, before });
        setError(null);
      })
      .catch((caught: unknown) => !cancelled && setError(caught instanceof Error ? caught.message : 'Could not load the year.'));
    return () => {
      cancelled = true;
    };
  }, [year, today, version]);

  const worth = useMemo(() => (history ? buildNetWorth({ ...history, today }).points : null), [history, today]);
  const review = useMemo(
    () => (worth && totals && totals.year === year ? buildYearInReview({ year, today, totals: totals.totals, before: totals.before, worth }) : null),
    [worth, totals, year, today],
  );

  return {
    loading: review === null && error === null,
    error,
    years: worth ? yearsWithHistory(worth, today) : [year],
    year,
    setYear,
    review,
  };
}
