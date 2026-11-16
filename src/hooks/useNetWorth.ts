import { useEffect, useMemo, useState } from 'react';
import type { Account, EnrichedTransaction, NetWorthPoint } from '../types';
import { listAccounts, listTransactionsThrough } from '../services/dataService';
import { addMonthsISO, todayISO } from '../services/dateUtils';
import { buildNetWorth, netWorthChange } from '../services/netWorth';
import { useDataVersion } from './useDataVersion';

export type NetWorthRange = '1y' | '2y' | 'all';
const HISTORY_MONTHS: Record<Exclude<NetWorthRange, 'all'>, number> = { '1y': 12, '2y': 24 };

/**
 * Reports → Net worth: what every connected account held, minus what the
 * cards and loans owed, at the end of each month. All accounts, whatever the
 * header's filter says — a net worth of some accounts isn't one.
 */
export function useNetWorth(): {
  loading: boolean;
  error: string | null;
  accounts: { accountId: number; name: string; kind: 'deposit' | 'debt' }[];
  /** The months in the chosen range, oldest first; the last is this month, as of today. */
  points: NetWorthPoint[];
  now?: NetWorthPoint;
  /** Against last month, and against the same month a year ago — null when that month can't be compared. */
  sinceLastMonth: { fromMonth: string; cents: number } | null;
  sinceLastYear: { fromMonth: string; cents: number } | null;
  /** Since the first month that counts every account (when that isn't this month). */
  sinceStart: { fromMonth: string; cents: number } | null;
  /** Accounts whose history starts after the first month shown. */
  partial: { name: string; from: string }[];
  /** The first month of history, when the chosen range starts after it. */
  hiddenFrom?: string;
  thisMonth: string;
  range: NetWorthRange;
  setRange: (range: NetWorthRange) => void;
} {
  const version = useDataVersion();
  const today = todayISO();
  const [data, setData] = useState<{ accounts: Account[]; transactions: EnrichedTransaction[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Everything there is, like the debt burn-down: imported history is the point of having imported it.
  const [range, setRange] = useState<NetWorthRange>('all');

  useEffect(() => {
    let cancelled = false;
    Promise.all([listAccounts(), listTransactionsThrough(today)])
      .then(([accounts, transactions]) => {
        if (cancelled) return;
        setData({ accounts, transactions });
        setError(null);
      })
      .catch((caught: unknown) => !cancelled && setError(caught instanceof Error ? caught.message : 'Could not load your accounts.'));
    return () => {
      cancelled = true;
    };
  }, [today, version]);

  const worth = useMemo(() => (data ? buildNetWorth({ accounts: data.accounts, transactions: data.transactions, today }) : null), [data, today]);
  const all = worth?.points ?? [];
  const thisMonth = today.slice(0, 7);
  const from = range === 'all' ? '' : addMonthsISO(`${thisMonth}-01`, -(HISTORY_MONTHS[range] - 1)).slice(0, 7);
  const points = all.filter((point) => point.month >= from);
  const firstShown = points[0]?.month;
  const earliest = all[0]?.month;
  const partial = (worth?.accounts ?? []).flatMap(({ accountId, name }) => {
    const starts = points.find((point) => point.balanceCents[accountId] !== null)?.month;
    return firstShown && starts && starts > firstShown ? [{ name, from: starts }] : [];
  });
  const monthsAgo = (count: number) => addMonthsISO(`${thisMonth}-01`, -count).slice(0, 7);

  return {
    loading: !data && !error,
    error,
    accounts: worth?.accounts ?? [],
    points,
    ...(all.length > 0 && { now: all[all.length - 1]! }),
    sinceLastMonth: netWorthChange(all, monthsAgo(1)),
    sinceLastYear: netWorthChange(all, monthsAgo(12)),
    sinceStart: worth?.completeFrom ? netWorthChange(all, worth.completeFrom) : null,
    partial,
    ...(range !== 'all' && earliest && firstShown && earliest < firstShown && { hiddenFrom: earliest }),
    thisMonth,
    range,
    setRange,
  };
}
