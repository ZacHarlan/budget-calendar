import { useEffect, useMemo, useState } from 'react';
import type {
  Account,
  AccountFilter,
  CalendarEntry,
  DayData,
  EnrichedTransaction,
  ISODate,
  RecurringException,
  RecurringRule,
} from '../types';
import { computeDailySummaries } from '../services/balance';
import { cancelledSeries, endStoppedRules, stoppedSeries } from '../services/cancellations';
import { buildDescriptionContext, parseDescription } from '../services/descriptionParser';
import {
  addDaysISO,
  eachDayISO,
  gridEndISO,
  gridStartISO,
  monthStartISO,
  todayISO,
} from '../services/dateUtils';
import {
  listAccounts,
  listExceptions,
  listRules,
  listTransactionsThrough,
} from '../services/dataService';
import { nameTransactions } from '../services/merchantTotals';
import { createPaymentMatcher } from '../services/paymentMatch';
import { kindOf } from '../services/planForecast';
import { projectFutureOccurrences } from '../services/recurrence';
import { inFilter } from '../services/accountFilter';
import { useDataVersion } from './useDataVersion';
import { useSettings } from './useSettings';

interface MonthDataState {
  accounts: Account[];
  transactions: EnrichedTransaction[];
  rules: RecurringRule[];
  exceptions: RecurringException[];
  loaded: boolean;
}

const EMPTY_STATE: MonthDataState = {
  accounts: [],
  transactions: [],
  rules: [],
  exceptions: [],
  loaded: false,
};

interface MonthData {
  /** Every day of the calendar grid (leading/trailing weeks included). */
  days: DayData[];
  /** Grid days chunked into weeks of 7 for the month view. */
  weeks: DayData[][];
  today: ISODate;
  loading: boolean;
  /**
   * True when every account in view holds money, so the balance is cash and a
   * low one means an overdraft. With a card or loan in view it is a debt or
   * net-worth figure, and threshold warnings would be noise.
   */
  cashView: boolean;
}

/**
 * Assembles everything one calendar month needs: per-day entries (actual
 * transactions + projected recurring occurrences) and per-day net/running
 * balance for the active account filter. Recomputes on any data change.
 */
export function useMonthData(monthAnchor: ISODate, filter: AccountFilter): MonthData {
  const version = useDataVersion();
  const [state, setState] = useState<MonthDataState>(EMPTY_STATE);

  const today = todayISO();
  const gridStart = gridStartISO(monthAnchor);
  const gridEnd = gridEndISO(monthAnchor);
  const monthStart = monthStartISO(monthAnchor);

  // A selection is a list: compared by what it holds, not by identity.
  const selection = filter === 'all' ? 'all' : filter.join(',');
  useEffect(() => {
    let cancelled = false;
    const accountIds = selection === 'all' ? undefined : selection.split(',').map(Number);
    Promise.all([
      listAccounts(),
      listTransactionsThrough(gridEnd, accountIds),
      listRules(accountIds),
      listExceptions(),
    ]).then(([accounts, transactions, rules, exceptions]) => {
      if (cancelled) return;
      setState({ accounts, transactions, rules, exceptions, loaded: true });
    });
    return () => {
      cancelled = true;
    };
  }, [version, gridEnd, selection]);

  // Which real payments belong to which rule: needs every row named, so it is worked out once per load.
  const named = useMemo(() => nameTransactions(state.transactions), [state.transactions]);
  const matcher = useMemo(() => createPaymentMatcher({ rules: state.rules, transactions: named, today }), [state.rules, named, today]);
  // A subscription the user cancelled is not on the calendar past its last charge (services/cancellations.ts).
  const { settings } = useSettings();
  const projectedRules = useMemo(
    () => endStoppedRules(state.rules, matcher.seriesOf, stoppedSeries(cancelledSeries({ cancelledSubscriptions: settings.cancelledSubscriptions }), named)),
    [state.rules, matcher, named, settings.cancelledSubscriptions],
  );

  return useMemo(() => {
    const filteredAccounts = state.accounts.filter((account) => account.id !== undefined && inFilter(filter, account.id));

    // Project from tomorrow through grid end — occurrences between today and
    // a far-future displayed month still affect that month's running balance.
    // A bill already paid a few days early is not projected again.
    const occurrences = matcher.reconcile(projectFutureOccurrences(projectedRules, state.exceptions, today, addDaysISO(today, 1), gridEnd));

    const summaries = computeDailySummaries({
      accounts: filteredAccounts,
      transactions: state.transactions,
      occurrences,
      rangeStart: gridStart,
      rangeEnd: gridEnd,
    });

    const entriesByDay = new Map<ISODate, CalendarEntry[]>();
    const push = (date: ISODate, entry: CalendarEntry) => {
      const list = entriesByDay.get(date);
      if (list) list.push(entry);
      else entriesByDay.set(date, [entry]);
    };
    // Bank text ("DEBIT CARD HY-VEE #1234 …") is shown parsed; what the user typed is not
    // touched. The parser learns cities/account names from the loaded history.
    const descriptionContext = buildDescriptionContext(
      state.transactions.map((tx) => tx.description),
      state.accounts,
    );
    for (const tx of state.transactions) {
      if (tx.date < gridStart || tx.date > gridEnd) continue;
      const display = tx.source === 'manual' ? undefined : parseDescription(tx.description, descriptionContext);
      push(tx.date, { kind: 'transaction', transaction: tx, ...(display?.parsed && { display }) });
    }
    for (const occ of occurrences) {
      if (occ.date >= gridStart) push(occ.date, { kind: 'occurrence', occurrence: occ });
    }

    const days: DayData[] = eachDayISO(gridStart, gridEnd).map((date) => {
      const summary = summaries.get(date) ?? { date, netCents: 0, startBalanceCents: 0, endBalanceCents: 0 };
      return {
        ...summary,
        inMonth: date.slice(0, 7) === monthStart.slice(0, 7),
        entries: entriesByDay.get(date) ?? [],
      };
    });

    const weeks: DayData[][] = [];
    for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));

    const cashView = filteredAccounts.length > 0 && filteredAccounts.every((account) => kindOf(account) === 'deposit');
    return { days, weeks, today, loading: !state.loaded, cashView };
  }, [state, matcher, projectedRules, filter, gridStart, gridEnd, monthStart, today]);
}
