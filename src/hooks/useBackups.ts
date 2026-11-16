import { useCallback, useEffect, useRef, useState } from 'react';
import type { BackupStatus } from '../types';
import { backupDownloadUrl, getBackupStatus, restoreBackup } from '../services/dataService';

/**
 * Settings › Your data: the backups there are, the address "Back up now"
 * downloads from, and restoring one. After a restore everything on screen is
 * out of date, so `onRestored` (by default) reloads the page.
 */
export function useBackups(onRestored: () => void = () => window.location.reload()): {
  status: BackupStatus | null;
  downloadUrl: string;
  error: string | null;
  busy: boolean;
  restored: boolean;
  restore: (file: File) => Promise<void>;
} {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [restored, setRestored] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    let alive = true;
    getBackupStatus().then(
      (next) => alive && setStatus(next),
      (caught: unknown) => alive && setError(caught instanceof Error ? caught.message : 'Could not load the backups.'),
    );
    return () => {
      alive = false;
    };
  }, []);

  const restore = useCallback(
    async (file: File) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setBusy(true);
      setError(null);
      try {
        await restoreBackup(file);
        setRestored(true);
        onRestored();
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'The backup could not be restored.');
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [onRestored],
  );

  return { status, downloadUrl: backupDownloadUrl(), error, busy, restored, restore };
}
