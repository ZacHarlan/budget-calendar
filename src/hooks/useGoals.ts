import { useCallback, useMemo, useState } from 'react';
import type { Account, GoalPlan } from '../types';
import { createRule, deleteRule, updateRule } from '../services/dataService';
import { todayISO } from '../services/dateUtils';
import { type GoalInput, goalRule, planGoals } from '../services/goals';
import { kindOf } from '../services/planForecast';
import { useAccounts } from './useAccounts';
import { useRecurringRules } from './useRecurringRules';

/**
 * Savings goals: the list with where each one's saving stands, and adding,
 * changing or removing one. Saved as recurring rules marked as goals, so the
 * calendar, the forecast and safe to spend pick them up at once.
 */
export function useGoals(): {
  loading: boolean;
  error: string | null;
  plan: GoalPlan;
  today: string;
  /** Accounts money can be kept in (not cards or loans) — the first is the default. */
  keptIn: Account[];
  save: (input: GoalInput, ruleId?: number) => Promise<boolean>;
  remove: (ruleId: number) => Promise<boolean>;
} {
  const today = todayISO();
  const { rules, loading: rulesLoading } = useRecurringRules();
  const { accounts, loading: accountsLoading } = useAccounts();
  const [error, setError] = useState<string | null>(null);

  const plan = useMemo(() => planGoals(rules, today), [rules, today]);
  const keptIn = useMemo(() => accounts.filter((account) => kindOf(account) === 'deposit'), [accounts]);

  const save = useCallback(async (input: GoalInput, ruleId?: number) => {
    setError(null);
    try {
      const rule = goalRule(input);
      if (ruleId === undefined) await createRule({ ...rule, createdAt: new Date().toISOString() });
      else await updateRule(ruleId, rule);
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save that goal.');
      return false;
    }
  }, []);

  const remove = useCallback(async (ruleId: number) => {
    setError(null);
    try {
      await deleteRule(ruleId);
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not remove that goal.');
      return false;
    }
  }, []);

  return { loading: rulesLoading || accountsLoading, error, plan, today, keptIn, save, remove };
}
