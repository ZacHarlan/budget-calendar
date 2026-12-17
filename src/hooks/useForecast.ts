import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Account, AccountFilter, DetectedRecurring, EnrichedTransaction, ForecastAccuracy, ForecastAccuracyMonth, ForecastResult, IrregularEstimate, OverdueItem, RecurringException, RecurringRule, WhatIfComparison, WhatIfItem, ISODate } from '../types';
import { createRules, listAccounts, listExceptions, listRules, listTransactionsThrough } from '../services/dataService';
import { addMonthsISO, monthEndISO, monthStartISO, todayISO } from '../services/dateUtils';
import { cancelledSeries } from '../services/cancellations';
import { createBacktest, summarizeAccuracy } from '../services/forecastAccuracy';
import { analyzeHistory, type HistoryAnalysis, kindOf, projectPlan } from '../services/planForecast';
import { compareWhatIf, whatIfRules } from '../services/whatIf';
import { useDataVersion } from './useDataVersion';
import { useSettings } from './useSettings';

interface ForecastState {
  accounts: Account[];
  transactions: EnrichedTransaction[];
  rules: RecurringRule[];
  exceptions: RecurringException[];
  loaded: boolean;
}

const EMPTY: ForecastState = { accounts: [], transactions: [], rules: [], exceptions: [], loaded: false };

/**
 * Everything a forward look needs, re-read whenever data changes (never on a
 * settings-only save). `enabled: false` skips the load — the whole history
 * is not fetched for a view that is not showing.
 */
export function useForecastInputs(horizonEnd: string, enabled = true): { state: ForecastState; error: string | null } {
  const version = useDataVersion();
  const [state, setState] = useState<ForecastState>(EMPTY);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    setError(null);
    Promise.all([listAccounts(), listTransactionsThrough(horizonEnd), listRules(), listExceptions()])
      .then(([accounts, transactions, rules, exceptions]) => {
        if (!cancelled) setState({ accounts, transactions, rules, exceptions, loaded: true });
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(caught instanceof Error ? caught.message : 'Could not load the forecast.');
      });
    return () => {
      cancelled = true;
    };
  }, [horizonEnd, version, enabled]);

  return { state, error };
}

/** The history worked out once per load: naming, detection and rule links (the expensive part). */
export function useHistoryAnalysis(state: ForecastState, today: string): HistoryAnalysis | null {
  return useMemo(() => (state.loaded ? analyzeHistory({ ...state, today }) : null), [state, today]);
}

/**
 * How right the forecast has been (services/forecastAccuracy.ts) for the same
 * accounts and turned-off proposals the page shows. Each month judged is a
 * whole history analysis — about as costly as the page's own — so it starts
 * after the page has drawn and judges one month per task, letting the page
 * paint and respond in between. Null while checking.
 */
function useForecastAccuracy(
  state: ForecastState,
  analysis: HistoryAnalysis | null,
  today: string,
  accountIds: ReadonlySet<number> | undefined,
  ignored: ReadonlySet<string>,
  cancelled: ReadonlyMap<string, ISODate>,
): ForecastAccuracy | 'failed' | null {
  const source = useMemo(() => ({ analysis, accountIds, ignored, cancelled }), [analysis, accountIds, ignored, cancelled]);
  const [done, setDone] = useState<{ source: typeof source; accuracy: ForecastAccuracy | 'failed' } | null>(null);

  useEffect(() => {
    const { analysis: named } = source;
    if (!named) return undefined;
    let timer: ReturnType<typeof setTimeout>;
    let backtest: ReturnType<typeof createBacktest> | null = null;
    const months: ForecastAccuracyMonth[] = [];
    const step = () => {
      try {
        // The rows the page already named (naming is the costly part of reading the history).
        backtest ??= createBacktest({ ...state, transactions: named.transactions, today, accountIds: source.accountIds, ignoredKeys: source.ignored, cancelled: source.cancelled });
        const next = backtest.months[months.length];
        if (next !== undefined) months.push(backtest.judge(next));
        if (months.length < backtest.months.length) timer = setTimeout(step, 0);
        else setDone({ source, accuracy: summarizeAccuracy(months) });
      } catch (caught) {
        // The rest of the page stands without it; the card says so in plain words.
        console.warn('Forecast accuracy check failed:', caught);
        setDone({ source, accuracy: 'failed' });
      }
    };
    timer = setTimeout(step, 0);
    return () => clearTimeout(timer);
  }, [source, state, today]);

  return done?.source === source ? done.accuracy : null;
}

/**
 * The forward look for the accounts in view: what recurs, and what that
 * means for the months ahead. Detection is a proposal, never a commitment —
 * proposals are projected so their effect is visible before anything is
 * saved; saving turns the chosen ones into real recurring rules. Turning one
 * off is remembered, so safe to spend and the emails leave it out too.
 */
export function useForecast(
  months: number,
  filter: AccountFilter,
  /** Pretend items to compare the plan against (the page's own; never saved). */
  whatIf: WhatIfItem[] = [],
): {
  loading: boolean;
  error: string | null;
  detected: DetectedRecurring[];
  included: ReadonlySet<string>;
  toggle: (key: string) => void;
  savedRuleCount: number;
  irregular: IrregularEstimate;
  forecast: ForecastResult | null;
  /** The plan beside the plan with the what-ifs; null when there are none (or nothing to project onto). */
  comparison: WhatIfComparison | null;
  /** True when a low point means an overdraft (no debt accounts in view). */
  overdraftRelevant: boolean;
  /** Bills and pay that should have happened by now and have not. */
  overdue: OverdueItem[];
  /** How right the forecast was over the last whole months; null while it is checked, 'failed' if it could not be. */
  accuracy: ForecastAccuracy | 'failed' | null;
  saving: boolean;
  save: () => Promise<number>;
} {
  const today = todayISO();
  const horizonEnd = monthEndISO(addMonthsISO(monthStartISO(today), months - 1));
  const { state, error: loadError } = useForecastInputs(horizonEnd);
  const { settings, loaded: settingsLoaded, updateSettings } = useSettings();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const accountIds = useMemo(() => (filter === 'all' ? undefined : new Set(filter)), [filter]);
  const ignored = useMemo(() => new Set(settings.ignoredRecurring ?? []), [settings.ignoredRecurring]);
  const cancelled = useMemo(() => cancelledSeries({ cancelledSubscriptions: settings.cancelledSubscriptions }), [settings.cancelledSubscriptions]);

  // Detection runs once per load; ticking a box only re-projects.
  const analysis = useHistoryAnalysis(state, today);
  const plan = useMemo(() => (analysis ? projectPlan(analysis, { months, accountIds, ignoredKeys: ignored, cancelled }) : null), [analysis, months, accountIds, ignored, cancelled]);

  // What-ifs go on an account in view — one that holds money when there is one (where a payment would come from).
  const whatIfAccount = useMemo(() => {
    const inView = state.accounts.filter((account) => account.id !== undefined && (!accountIds || accountIds.has(account.id)));
    return (inView.find((account) => kindOf(account) === 'deposit') ?? inView[0])?.id;
  }, [state.accounts, accountIds]);
  const comparison = useMemo(() => {
    if (!analysis || !plan || whatIf.length === 0 || whatIfAccount === undefined) return null;
    const withWhatIf = projectPlan(analysis, { months, accountIds, ignoredKeys: ignored, cancelled, withOverdue: false, whatIf: whatIfRules(whatIf, whatIfAccount) });
    return compareWhatIf(plan.forecast, withWhatIf.forecast);
  }, [analysis, plan, whatIf, whatIfAccount, months, accountIds, ignored, cancelled]);

  // Never the what-ifs: the forecast is judged as it stands.
  const accuracy = useForecastAccuracy(state, analysis, today, accountIds, ignored, cancelled);

  const detected = plan?.detected ?? [];
  const included = useMemo(() => new Set(detected.map((item) => item.key).filter((key) => !ignored.has(key))), [detected, ignored]);

  const toggle = useCallback(
    (key: string) => {
      // Before the saved settings arrive, a save would overwrite them with the placeholder.
      if (!settingsLoaded) return;
      const next = new Set(ignored);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      setSaveError(null);
      updateSettings({ ...settings, ignoredRecurring: [...next].sort() }).catch((caught: unknown) => {
        setSaveError(caught instanceof Error ? caught.message : 'Could not save that choice.');
      });
    },
    [ignored, settings, settingsLoaded, updateSettings],
  );

  const save = useCallback(async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const chosen = detected.filter((item) => included.has(item.key));
      await createRules(chosen.map(({ rule: { id: _id, ...rule } }) => ({ ...rule, createdAt: new Date().toISOString() })));
      return chosen.length;
    } catch (caught) {
      setSaveError(caught instanceof Error ? caught.message : 'Could not save the recurring items.');
      return 0;
    } finally {
      setSaving(false);
    }
  }, [detected, included]);

  return {
    loading: !state.loaded && loadError === null,
    error: loadError ?? saveError,
    detected,
    included,
    toggle,
    // Occasions are listed on their own card, not counted as recurring bills and pay.
    savedRuleCount: state.rules.filter((rule) => rule.purpose === undefined && (!accountIds || accountIds.has(rule.accountId))).length,
    irregular: plan?.irregular ?? { incomeCentsPerMonth: 0, spendCentsPerMonth: 0, internalNetCentsPerMonth: 0, spendByCategory: [], spendRange: { lowCents: 0, highCents: 0 } },
    forecast: plan?.forecast ?? null,
    comparison,
    overdraftRelevant: plan?.overdraftRelevant ?? false,
    overdue: plan?.overdue ?? [],
    accuracy,
    saving,
    save,
  };
}
