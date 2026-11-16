import { useCallback, useMemo, useState } from 'react';
import type { AlertRunOutcome, Budget, BudgetMonth } from '../types';
import { budgetHistory, NEAR_LIMIT } from '../services/budgets';
import { sendBudgetTestEmail } from '../services/dataService';
import { todayISO } from '../services/dateUtils';
import { useForecastInputs } from './useForecast';
import { useSettings } from './useSettings';

const HISTORY_MONTHS = 6;

/**
 * Reports → Budgets: each budget's month so far and the months before, from
 * the whole history (the same numbers its email uses). Budgets are kept in
 * settings; saving one notifies settings readers only.
 */
export function useBudgets(): {
  loading: boolean;
  error: string | null;
  /** Each budget with its last six months, oldest first (the last is this month). */
  budgets: { budget: Budget; months: BudgetMonth[] }[];
  nearLimit: number;
  save: (budget: Omit<Budget, 'id'> & { id?: string }) => Promise<void>;
  remove: (id: string) => Promise<void>;
  sendTest: (id: string) => Promise<AlertRunOutcome>;
} {
  const today = todayISO();
  const { state, error: loadError } = useForecastInputs(today);
  const { settings, loaded, updateSettings } = useSettings();
  const [saveError, setSaveError] = useState<string | null>(null);
  const saved = useMemo(() => settings.budgets ?? [], [settings.budgets]);

  const budgets = useMemo(
    () => (state.loaded ? saved.map((budget) => ({ budget, months: budgetHistory(budget, state.transactions, today, HISTORY_MONTHS) })) : []),
    [saved, state, today],
  );

  const write = useCallback(
    async (next: Budget[]) => {
      if (!loaded) return;
      setSaveError(null);
      try {
        await updateSettings({ ...settings, budgets: next });
      } catch (caught) {
        setSaveError(caught instanceof Error ? caught.message : 'That could not be saved.');
        throw caught;
      }
    },
    [loaded, settings, updateSettings],
  );

  return {
    loading: (!state.loaded || !loaded) && !loadError,
    error: loadError ?? saveError,
    budgets,
    nearLimit: NEAR_LIMIT,
    save: async ({ id, ...rest }) => {
      const slug = rest.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'budget';
      // A new budget remembers the day it was made; an edit keeps it.
      const createdAt = id ? saved.find((other) => other.id === id)?.createdAt : todayISO();
      const budget: Budget = { id: id ?? `${slug}-${Date.now().toString(36)}`, ...rest, ...(createdAt && { createdAt }) };
      await write(id ? saved.map((other) => (other.id === id ? budget : other)) : [...saved, budget]);
    },
    remove: (id) => write(saved.filter((budget) => budget.id !== id)),
    sendTest: sendBudgetTestEmail,
  };
}
