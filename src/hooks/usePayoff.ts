import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Account, CreditFloat, EnrichedTransaction, PayoffDebt, PayoffResult, PayoffStrategy, UnconnectedLender } from '../types';
import { listAccounts, listTransactionsThrough, updateAccount } from '../services/dataService';
import { todayISO } from '../services/dateUtils';
import { creditFloats, debtsFrom, defaultBudgetCents, planPayoff, unconnectedLenders } from '../services/payoff';
import { useDataVersion } from './useDataVersion';

/**
 * The payoff planner's state: the debts and their terms, a monthly budget
 * and strategy the user controls, and the plan — plus a "what if" run with
 * extra money, and the other strategy for comparison.
 */
export function usePayoff(): {
  loading: boolean;
  error: string | null;
  debts: PayoffDebt[];
  lenders: UnconnectedLender[];
  floats: CreditFloat[];
  budgetCents: number;
  setBudgetCents: (cents: number) => void;
  strategy: PayoffStrategy;
  setStrategy: (strategy: PayoffStrategy) => void;
  extraCents: number;
  setExtraCents: (cents: number) => void;
  plan: PayoffResult | null;
  withExtra: PayoffResult | null;
  otherStrategy: PayoffResult | null;
  /** Resolves true once saved; false (with `error` set) when it could not be. */
  updateTerms: (accountId: number, changes: Pick<Account, 'aprBps' | 'minimumPaymentCents' | 'kind'>) => Promise<boolean>;
} {
  const version = useDataVersion();
  const today = todayISO();
  const [data, setData] = useState<{ accounts: Account[]; transactions: EnrichedTransaction[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [budgetOverride, setBudgetOverride] = useState<number | null>(null);
  const [strategy, setStrategy] = useState<PayoffStrategy>('avalanche');
  const [extraCents, setExtraCents] = useState(0);

  useEffect(() => {
    let cancelled = false;
    Promise.all([listAccounts(), listTransactionsThrough(today)])
      .then(([accounts, transactions]) => {
        if (cancelled) return;
        setData({ accounts, transactions });
        setError(null); // a later load that works clears an earlier failure
      })
      .catch((caught: unknown) => !cancelled && setError(caught instanceof Error ? caught.message : 'Could not load your debts.'));
    return () => {
      cancelled = true;
    };
  }, [today, version]);

  const debts = useMemo(() => (data ? debtsFrom(data.accounts, data.transactions, today) : []), [data, today]);
  const lenders = useMemo(() => (data ? unconnectedLenders(data.accounts, data.transactions, today) : []), [data, today]);
  const floats = useMemo(() => (data ? creditFloats(data.accounts, data.transactions, today) : []), [data, today]);

  // Default: the pace already being paid, never below what the minimums demand (the Monday email uses the same rule).
  const budgetCents = budgetOverride ?? defaultBudgetCents(debts);

  const plan = useMemo(() => (data ? planPayoff(debts, budgetCents, strategy, today) : null), [data, debts, budgetCents, strategy, today]);
  const withExtra = useMemo(
    () => (data && extraCents > 0 ? planPayoff(debts, budgetCents + extraCents, strategy, today) : null),
    [data, debts, budgetCents, extraCents, strategy, today],
  );
  const otherStrategy = useMemo(
    () => (data ? planPayoff(debts, budgetCents, strategy === 'avalanche' ? 'snowball' : 'avalanche', today) : null),
    [data, debts, budgetCents, strategy, today],
  );

  const updateTerms = useCallback(async (accountId: number, changes: Pick<Account, 'aprBps' | 'minimumPaymentCents' | 'kind'>) => {
    setError(null);
    try {
      await updateAccount(accountId, changes);
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save that change.');
      return false;
    }
  }, []);

  return {
    loading: data === null && error === null,
    error,
    debts,
    lenders,
    floats,
    budgetCents,
    setBudgetCents: setBudgetOverride,
    strategy,
    setStrategy,
    extraCents,
    setExtraCents,
    plan,
    withExtra,
    otherStrategy,
    updateTerms,
  };
}
