import { useCallback, useMemo, useState } from 'react';
import type { Account, OccasionPlan, RecurringRule } from '../types';
import { createRule, deleteRule, updateRule } from '../services/dataService';
import { todayISO } from '../services/dateUtils';
import { isOccasion, type OccasionInput, occasionDay, occasionRule, planOccasions } from '../services/occasions';
import { kindOf } from '../services/planForecast';
import { useAccounts } from './useAccounts';
import { useRecurringRules } from './useRecurringRules';

export interface OccasionRow {
  ruleId: number;
  name: string;
  month: number;
  day: number;
  budgetCents: number;
  accountId: number;
  /** Its next date (today counts). */
  next?: string;
  daysAway?: number;
  /** The month ("YYYY-MM") its money goes aside. */
  fundMonth?: string;
  /** That month has passed: the money is taken to be set aside already. */
  saved?: boolean;
}

/**
 * Birthdays and anniversaries with a budget: the list, what to set aside each
 * month, and adding, changing or removing one. Saved as recurring rules
 * marked as occasions, so the calendar and forecast pick them up at once.
 */
export function useOccasions(): {
  loading: boolean;
  error: string | null;
  occasions: OccasionRow[];
  plan: OccasionPlan;
  /** Accounts money can be spent from (not cards or loans) — the first is the default. */
  spendFrom: Account[];
  save: (input: OccasionInput, ruleId?: number) => Promise<boolean>;
  remove: (ruleId: number) => Promise<boolean>;
} {
  const today = todayISO();
  const { rules, loading: rulesLoading } = useRecurringRules();
  const { accounts, loading: accountsLoading } = useAccounts();
  const [error, setError] = useState<string | null>(null);

  const plan = useMemo(() => planOccasions(rules, today), [rules, today]);
  const occasions = useMemo(() => {
    const next = new Map(plan.upcoming.map((item) => [item.ruleId, item]));
    return rules
      .filter((rule): rule is RecurringRule & { id: number } => isOccasion(rule) && rule.id !== undefined)
      .map((rule) => ({
        ruleId: rule.id,
        name: rule.description,
        ...occasionDay(rule),
        budgetCents: Math.abs(rule.amountCents),
        accountId: rule.accountId,
        next: next.get(rule.id)?.date,
        daysAway: next.get(rule.id)?.daysAway,
        fundMonth: next.get(rule.id)?.fundMonth,
        saved: next.get(rule.id)?.saved,
      }))
      .sort((a, b) => (a.next ?? '9999').localeCompare(b.next ?? '9999') || a.name.localeCompare(b.name));
  }, [rules, plan]);
  const spendFrom = useMemo(() => accounts.filter((account) => kindOf(account) === 'deposit'), [accounts]);

  const save = useCallback(
    async (input: OccasionInput, ruleId?: number) => {
      setError(null);
      try {
        const rule = occasionRule(input, today);
        if (ruleId === undefined) await createRule({ ...rule, createdAt: new Date().toISOString() });
        else await updateRule(ruleId, rule);
        return true;
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Could not save that occasion.');
        return false;
      }
    },
    [today],
  );

  const remove = useCallback(async (ruleId: number) => {
    setError(null);
    try {
      await deleteRule(ruleId);
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not remove that occasion.');
      return false;
    }
  }, []);

  return { loading: rulesLoading || accountsLoading, error, occasions, plan, spendFrom, save, remove };
}
