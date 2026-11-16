import { useCallback, useEffect, useState } from 'react';
import type { LegacyDump, LegacyImportResult } from '../types';
import { dismissLegacyData, findLegacyData, migrateLegacyData } from '../services/legacyMigration';

/** Offers the one-time move of old browser (IndexedDB) data into Postgres. */
export function useLegacyMigration(): {
  pending: LegacyDump | null;
  result: LegacyImportResult | null;
  error: string | null;
  busy: boolean;
  migrate: () => Promise<void>;
  dismiss: () => void;
} {
  const [pending, setPending] = useState<LegacyDump | null>(null);
  const [result, setResult] = useState<LegacyImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void findLegacyData().then((dump) => {
      if (!cancelled) setPending(dump);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const migrate = useCallback(async () => {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      setResult(await migrateLegacyData(pending));
      setPending(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Moving the data failed.');
    } finally {
      setBusy(false);
    }
  }, [pending]);

  const dismiss = useCallback(() => {
    dismissLegacyData();
    setPending(null);
  }, []);

  return { pending, result, error, busy, migrate, dismiss };
}
