import { useEffect, useState } from 'react';
import type { AccountFilter, TransactionSearchResult } from '../types';
import { searchTransactions } from '../services/dataService';
import { useDataVersion } from './useDataVersion';

const DEBOUNCE_MS = 250;
const MIN_QUERY_LENGTH = 2;

interface TransactionSearch {
  /** Null until a long-enough query has results (or while the box is empty). */
  result: TransactionSearchResult | null;
  searching: boolean;
  error: string | null;
}

/**
 * Searches all history on the server as the user types (debounced), scoped
 * to the account being viewed, and re-runs when data changes underneath it.
 */
export function useTransactionSearch(query: string, filter: AccountFilter): TransactionSearch {
  const version = useDataVersion();
  const [state, setState] = useState<TransactionSearch>({ result: null, searching: false, error: null });
  const trimmed = query.trim();
  // A selection is a list: compared by what it holds, not by identity.
  const selection = filter === 'all' ? 'all' : filter.join(',');

  useEffect(() => {
    if (trimmed.length < MIN_QUERY_LENGTH) {
      setState({ result: null, searching: false, error: null });
      return undefined;
    }
    let cancelled = false;
    setState((previous) => ({ ...previous, searching: true, error: null }));
    const timer = setTimeout(() => {
      searchTransactions(trimmed, selection === 'all' ? undefined : selection.split(',').map(Number)).then(
        (result) => !cancelled && setState({ result, searching: false, error: null }),
        (caught: unknown) =>
          !cancelled && setState({ result: null, searching: false, error: caught instanceof Error ? caught.message : 'Search failed.' }),
      );
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [trimmed, selection, version]);

  return state;
}
