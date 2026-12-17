import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AccountFilter, AiAggregates, AiCorrectionResult, AiReport, AiStatus, MerchantTotal, NamedTransaction, ReportPeriod, EnrichedTransaction } from '../types';
import {
  applyAiCategories,
  correctAiCategory,
  getAiStatus,
  getAiSummary,
  getLatestAiReports,
  listTransactionsByCategory,
  startAiReport,
} from '../services/dataService';
import { todayISO } from '../services/dateUtils';
import { summarizeByMerchant } from '../services/merchantTotals';
import { reportPeriods } from '../services/reportPeriods';
import { useDataVersion, useSettingsVersion } from './useDataVersion';

const POLL_MS = 2_000;

/** Calendar months and trailing windows the report page can show. */
export function useReportPeriods(): ReportPeriod[] {
  const today = todayISO();
  return useMemo(() => reportPeriods(today), [today]);
}

interface AiReportState {
  status: AiStatus | null;
  /** The period's numbers — live from the database, free, never from the model. */
  aggregates: AiAggregates | null;
  /** The most recent run of any period and outcome (drives progress / failure display). */
  latest: AiReport | null;
  /** The newest finished AI write-up FOR THIS PERIOD, if one exists. */
  report: AiReport | null;
  /** A problem loading, starting a run, or applying categories (run failures live on `latest.error`). */
  error: string | null;
  applied: number | null;
  busy: boolean;
  /** Calls the model (costs tokens) — explicit user action only. */
  run: () => Promise<void>;
  applyCategories: () => Promise<void>;
}

/** A selection's accounts, stable for as long as it holds the same ones. */
function useSelection(filter: AccountFilter): { key: string; accountIds: number[] | undefined } {
  const key = filter === 'all' ? 'all' : filter.join(',');
  const accountIds = useMemo(() => (key === 'all' ? undefined : key.split(',').map(Number)), [key]);
  return { key, accountIds };
}

/**
 * Drives the reports page for one period — every account's, or the accounts
 * picked in the header. Changing either only re-reads the database; the
 * model is called solely by `run()`, and a write-up belongs to exactly the
 * accounts it was written for.
 */
export function useAiReport(period: ReportPeriod, filter: AccountFilter = 'all'): AiReportState {
  const { key: selection, accountIds } = useSelection(filter);
  const version = useDataVersion();
  const { periodStart, periodEnd } = period;
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [aggregates, setAggregates] = useState<AiAggregates | null>(null);
  const [latest, setLatest] = useState<AiReport | null>(null);
  const [report, setReport] = useState<AiReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  /** Guards against a slow response for a period the user has already left. */
  const current = useRef('');
  current.current = `${periodStart}|${periodEnd}|${selection}`;

  const refresh = useCallback(async () => {
    const key = `${periodStart}|${periodEnd}|${selection}`;
    const [summary, reports] = await Promise.all([getAiSummary(periodStart, periodEnd, accountIds), getLatestAiReports(periodStart, periodEnd, accountIds)]);
    if (current.current !== key) return;
    setAggregates(summary);
    setLatest(reports.latest);
    setReport(reports.latestCompleted);
  }, [periodStart, periodEnd, selection, accountIds]);

  // Re-read on data changes too (a correction moves `lastCorrectionAt`), and when the AI connection changes in Settings.
  const settingsVersion = useSettingsVersion();
  useEffect(() => {
    let alive = true;
    getAiStatus().then((next) => alive && setStatus(next), () => undefined);
    return () => {
      alive = false;
    };
  }, [version, settingsVersion]);

  useEffect(() => {
    setError(null);
    refresh().catch((caught: unknown) => setError(caught instanceof Error ? caught.message : 'Could not load the report.'));
  }, [refresh, version]);

  // Reading progress never calls the model, so polling while a run is active is free.
  // The last poll (running → finished) also refreshes the numbers: new categories were just learned.
  const running = latest?.status === 'running';
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(() => void refresh().catch(() => undefined), POLL_MS);
    return () => clearInterval(timer);
  }, [running, refresh]);

  const guarded = useCallback(async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }, []);

  const run = useCallback(
    () =>
      guarded(async () => {
        setApplied(null);
        setLatest(await startAiReport(periodStart, periodEnd, accountIds));
      }),
    [guarded, periodStart, periodEnd, accountIds],
  );

  const applyCategories = useCallback(
    () =>
      guarded(async () => {
        const { updated } = await applyAiCategories();
        setApplied(updated);
      }),
    [guarded],
  );

  return { status, aggregates, latest, report, error, applied, busy, run, applyCategories };
}

/**
 * The transactions behind one category of the period's report (null category
 * = nothing open), plus what each merchant in it cost.
 */
export function useCategoryTransactions(
  period: ReportPeriod,
  category: string | null,
  filter: AccountFilter = 'all',
): { transactions: NamedTransaction[] | null; merchants: MerchantTotal[]; error: string | null } {
  const version = useDataVersion();
  const { accountIds } = useSelection(filter);
  const [state, setState] = useState<{ transactions: EnrichedTransaction[] | null; error: string | null }>({ transactions: null, error: null });

  useEffect(() => {
    setState({ transactions: null, error: null });
    if (category === null) return undefined;
    let cancelled = false;
    listTransactionsByCategory(period.periodStart, period.periodEnd, category, accountIds).then(
      (transactions) => !cancelled && setState({ transactions, error: null }),
      (caught: unknown) => !cancelled && setState({ transactions: null, error: caught instanceof Error ? caught.message : 'Could not load the transactions.' }),
    );
    return () => {
      cancelled = true;
    };
  }, [period.periodStart, period.periodEnd, category, accountIds, version]);

  // Grouping is pure, so it only recomputes when the rows actually change.
  const summary = useMemo(
    () => (state.transactions ? summarizeByMerchant(state.transactions) : { named: null, merchants: [] }),
    [state.transactions],
  );
  return { transactions: summary.named, merchants: summary.merchants, error: state.error };
}

/** Corrects the AI's merchant/category for a transaction's kind; the fix covers every matching transaction and sticks. */
export function useCategoryCorrection(): {
  correct: (transactionId: number, merchant: string, category: string, sameAmount?: boolean) => Promise<AiCorrectionResult | null>;
  saving: boolean;
  error: string | null;
} {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const correct = useCallback(async (transactionId: number, merchant: string, category: string, sameAmount = false) => {
    setSaving(true);
    setError(null);
    try {
      return await correctAiCategory(transactionId, merchant, category, sameAmount);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the correction.');
      return null;
    } finally {
      setSaving(false);
    }
  }, []);
  return { correct, saving, error };
}
