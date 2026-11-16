import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_ALERT_SETTINGS } from '../services/alerts';
import { useSettings } from './useSettings';

/**
 * The first-run welcome: shown on the user's own data (never the demo) while
 * there are no accounts and setup was neither finished nor skipped. Once
 * shown it stays until finished, so bringing in the first accounts doesn't
 * end it halfway; `reopen` brings it back (the no-accounts banner).
 * Finishing or skipping saves `setupDone`, and it never shows on its own again.
 */
export function useWelcome({ demo, accountCount, accountsLoading }: { demo: boolean; accountCount: number; accountsLoading: boolean }): {
  show: boolean;
  /** Ends the welcome for good; `alertsOn` turns the daily email on (Gmail was set up in it). */
  finish: (options?: { alertsOn?: boolean }) => Promise<void>;
  reopen: () => void;
  /** Why finishing couldn't be saved. */
  error: string | null;
} {
  const { settings, loaded, updateSettings } = useSettings();
  const due = !demo && loaded && !accountsLoading && settings.setupDone !== true && accountCount === 0;
  const [kept, setKept] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (due) setKept(true);
  }, [due]);

  const finish = useCallback(
    async ({ alertsOn = false }: { alertsOn?: boolean } = {}) => {
      setError(null);
      // Never save over the real settings with the stand-in ones.
      if (!loaded) return setKept(false);
      try {
        await updateSettings({
          ...settings,
          setupDone: true,
          ...(alertsOn && { alerts: { ...(settings.alerts ?? DEFAULT_ALERT_SETTINGS), enabled: true } }),
        });
        setKept(false);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Could not save that setup is done.');
      }
    },
    [loaded, settings, updateSettings],
  );

  const reopen = useCallback(() => setKept(true), []);

  return { show: !demo && (due || kept), finish, reopen, error };
}
