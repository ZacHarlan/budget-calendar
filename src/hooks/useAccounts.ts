import { useEffect, useState } from 'react';
import type { Account } from '../types';
import { listAccounts } from '../services/dataService';
import { useDataVersion } from './useDataVersion';

export function useAccounts(): { accounts: Account[]; loading: boolean } {
  const version = useDataVersion();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    listAccounts().then((rows) => {
      if (cancelled) return;
      setAccounts(rows);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [version]);

  return { accounts, loading };
}
