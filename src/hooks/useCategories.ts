import { useEffect, useMemo, useState } from 'react';
import { listCategories } from '../services/dataService';
import { categoryOptions } from '../services/categories';
import { useDataVersion } from './useDataVersion';

/**
 * The categories offered when setting one by hand: the canonical list the
 * AI also chooses from, plus any category already in use that is not on it
 * (so nothing previously chosen disappears). Available on first render —
 * the canonical part needs no request.
 */
export function useCategories(): string[] {
  const version = useDataVersion();
  const [inUse, setInUse] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    listCategories().then((rows) => {
      if (!cancelled) setInUse(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [version]);

  return useMemo(() => categoryOptions(inUse), [inUse]);
}
