import { useMemo } from 'react';
import type { AccountFilter, SafeToSpend } from '../types';
import { addMonthsISO, monthEndISO, monthStartISO, todayISO } from '../services/dateUtils';
import { cancelledSeries } from '../services/cancellations';
import { safeToSpend } from '../services/safeToSpend';
import { useForecastInputs, useHistoryAnalysis } from './useForecast';
import { useSettings } from './useSettings';

/**
 * Safe to spend for the accounts in view — the chosen ones, or every
 * account that holds money when "All combined" is selected. Recomputed
 * whenever data changes (a sync, an edit), never on a timer; not worked out
 * at all while `enabled` is false (the chip only shows on the calendar).
 */
export function useSafeToSpend(filter: AccountFilter, enabled = true): SafeToSpend | null {
  const today = todayISO();
  const { state } = useForecastInputs(monthEndISO(addMonthsISO(monthStartISO(today), 2)), enabled);
  const { settings, loaded } = useSettings();
  const analysis = useHistoryAnalysis(state, today);
  const ignored = useMemo(() => new Set(settings.ignoredRecurring ?? []), [settings.ignoredRecurring]);
  const cancelled = useMemo(() => cancelledSeries({ cancelledSubscriptions: settings.cancelledSubscriptions }), [settings.cancelledSubscriptions]);

  return useMemo(() => {
    if (!enabled || !analysis || !loaded) return null;
    return safeToSpend({
      ...state,
      today,
      thresholdCents: settings.lowBalanceThresholdCents,
      accountIds: filter === 'all' ? undefined : new Set(filter),
      ignoredKeys: ignored,
      cancelled,
      analysis,
    });
  }, [enabled, analysis, state, loaded, settings.lowBalanceThresholdCents, filter, today, ignored, cancelled]);
}
