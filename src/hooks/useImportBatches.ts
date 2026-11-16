import { useCallback, useEffect, useState } from 'react';
import type { ImportBatch } from '../types';
import { listImportBatches, removeImportBatches } from '../services/dataService';

/** The history imports still in the data, and undoing them — one or several at a time. */
export function useImportBatches(): {
  batches: ImportBatch[] | null;
  error: string | null;
  busy: boolean;
  remove: (ids: number[]) => Promise<number | null>;
} {
  const [batches, setBatches] = useState<ImportBatch[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setBatches(await listImportBatches());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load the imports.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const remove = useCallback(
    async (ids: number[]) => {
      setBusy(true);
      setError(null);
      try {
        const removed = await removeImportBatches(ids);
        await load();
        return removed;
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Could not remove those.');
        return null;
      } finally {
        setBusy(false);
      }
    },
    [load],
  );

  return { batches, error, busy, remove };
}
