import { useEffect, useState } from 'react';
import type { RecurringRule } from '../types';
import { listRules } from '../services/dataService';
import { useDataVersion } from './useDataVersion';

export function useRecurringRules(): { rules: RecurringRule[]; loading: boolean } {
  const version = useDataVersion();
  const [rules, setRules] = useState<RecurringRule[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    listRules().then((rows) => {
      if (cancelled) return;
      setRules(rows);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [version]);

  return { rules, loading };
}
