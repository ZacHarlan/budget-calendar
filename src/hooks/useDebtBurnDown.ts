import { useEffect, useMemo, useState } from 'react';
import type { Account, BurnDownPoint, EnrichedTransaction, PayoffResult, PayoffStrategy } from '../types';
import { buildBurnDown, byLender } from '../services/debtBurnDown';
import { listAccounts, listTransactionsThrough } from '../services/dataService';
import { addMonthsISO, todayISO } from '../services/dateUtils';
import { debtsFrom, defaultBudgetCents } from '../services/payoff';
import { useDataVersion } from './useDataVersion';

export type BurnDownRange = '1y' | '2y' | 'all';
const HISTORY_MONTHS: Record<Exclude<BurnDownRange, 'all'>, number> = { '1y': 12, '2y': 24 };
/** The payment slider moves in these steps. */
const STEP_CENTS = 2_500;

/**
 * Reports → Debt burn-down: the history of what is owed, then the payoff
 * plan, for a monthly payment and strategy the reader can change on the spot
 * (nothing is saved — Plan › Debt payoff is where the plan is managed). Starts
 * from the pace already being paid, like Debt payoff and the Monday email.
 */
export function useDebtBurnDown(): {
  loading: boolean;
  error: string | null;
  series: { accountId: number; name: string }[];
  /** The months in the chosen range: history, then the plan. */
  points: BurnDownPoint[];
  /** For the stacked view: the accounts ordered by lender, named without it, and which belong to which lender. */
  lenders: ReturnType<typeof byLender>;
  plan: PayoffResult | null;
  /** First month every debt has a figure. */
  completeFrom?: string;
  /** Debts whose history starts after the first month shown (not in its total until then). */
  partial: { name: string; from: string }[];
  /** The first month of history, when the chosen range starts after it (so the page can offer All). */
  hiddenFrom?: string;
  thisMonth: string;
  budgetCents: number;
  paceCents: number;
  setBudgetCents: (cents: number) => void;
  sliderMin: number;
  sliderMax: number;
  step: number;
  strategy: PayoffStrategy;
  setStrategy: (strategy: PayoffStrategy) => void;
  range: BurnDownRange;
  setRange: (range: BurnDownRange) => void;
} {
  const version = useDataVersion();
  const today = todayISO();
  const [data, setData] = useState<{ accounts: Account[]; transactions: EnrichedTransaction[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [budgetOverride, setBudgetOverride] = useState<number | null>(null);
  const [strategy, setStrategy] = useState<PayoffStrategy>('avalanche');
  // Everything there is: history that was imported is the point of having imported it.
  const [range, setRange] = useState<BurnDownRange>('all');

  useEffect(() => {
    let cancelled = false;
    Promise.all([listAccounts(), listTransactionsThrough(today)])
      .then(([accounts, transactions]) => {
        if (cancelled) return;
        setData({ accounts, transactions });
        setError(null);
      })
      .catch((caught: unknown) => !cancelled && setError(caught instanceof Error ? caught.message : 'Could not load your debts.'));
    return () => {
      cancelled = true;
    };
  }, [today, version]);

  const debts = useMemo(() => (data ? debtsFrom(data.accounts, data.transactions, today) : []), [data, today]);
  const paceCents = defaultBudgetCents(debts);
  const minimums = debts.reduce((sum, debt) => sum + Math.min(debt.minimumCents, debt.owedCents), 0);
  const sliderMin = Math.ceil(minimums / STEP_CENTS) * STEP_CENTS;
  const sliderMax = Math.max(sliderMin + 20 * STEP_CENTS, Math.ceil((paceCents * 3) / STEP_CENTS) * STEP_CENTS);
  const budgetCents = budgetOverride ?? paceCents;

  const burnDown = useMemo(
    () => (data ? buildBurnDown({ accounts: data.accounts, transactions: data.transactions, today, budgetCents, strategy }) : null),
    [data, today, budgetCents, strategy],
  );

  const thisMonth = today.slice(0, 7);
  const from = range === 'all' ? '' : addMonthsISO(`${thisMonth}-01`, -(HISTORY_MONTHS[range] - 1)).slice(0, 7);
  const points = (burnDown?.points ?? []).filter((point) => point.month >= from);
  const earliest = burnDown?.points[0]?.kind === 'actual' ? burnDown.points[0].month : undefined;
  const firstShown = points[0]?.month;
  const partial = burnDown
    ? burnDown.series.flatMap(({ accountId, name }) => {
        const starts = points.find((point) => point.kind === 'actual' && point.owedCents[accountId] !== null)?.month;
        return firstShown && starts && starts > firstShown ? [{ name, from: starts }] : [];
      })
    : [];

  return {
    loading: !data && !error,
    error,
    series: burnDown?.series ?? [],
    points,
    lenders: byLender(burnDown?.series ?? []),
    plan: burnDown?.plan ?? null,
    ...(burnDown?.completeFrom && { completeFrom: burnDown.completeFrom }),
    partial,
    ...(range !== 'all' && earliest && firstShown && earliest < firstShown && { hiddenFrom: earliest }),
    thisMonth,
    budgetCents,
    paceCents,
    setBudgetCents: (cents) => setBudgetOverride(cents === paceCents ? null : cents),
    sliderMin,
    sliderMax,
    step: STEP_CENTS,
    strategy,
    setStrategy,
    range,
    setRange,
  };
}
