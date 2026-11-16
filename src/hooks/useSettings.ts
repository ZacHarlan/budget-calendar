import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppSettings } from '../types';
import { getSettings, saveSettings } from '../services/dataService';
import { useDataVersion, useSettingsVersion } from './useDataVersion';

const FALLBACK: AppSettings = { lowBalanceThresholdCents: 10_000 };

export function useSettings(): {
  settings: AppSettings;
  /** False while `settings` is still the fallback — don't save over the real ones. */
  loaded: boolean;
  /** Why the settings could not be read, if they could not. */
  error: string | null;
  retry: () => void;
  /** Saves; on failure the previous settings come back and the error is thrown to the caller. */
  updateSettings: (settings: AppSettings) => Promise<void>;
} {
  // A sync can change the settings on the server (remembered accounts), so data changes re-read them too.
  const dataVersion = useDataVersion();
  const settingsVersion = useSettingsVersion();
  const [attempt, setAttempt] = useState(0);
  const [settings, setSettings] = useState<AppSettings>(FALLBACK);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = useRef(settings);
  useEffect(() => {
    current.current = settings;
  }, [settings]);

  useEffect(() => {
    let cancelled = false;
    getSettings().then(
      (next) => {
        if (cancelled) return;
        setSettings(next);
        setLoaded(true);
        setError(null);
      },
      (caught: unknown) => {
        if (!cancelled) setError(caught instanceof Error ? caught.message : 'Could not load the settings.');
      },
    );
    return () => {
      cancelled = true;
    };
  }, [dataVersion, settingsVersion, attempt]);

  const updateSettings = useCallback(async (next: AppSettings) => {
    const previous = current.current;
    setSettings(next);
    try {
      await saveSettings(next);
    } catch (caught) {
      setSettings(previous);
      throw caught;
    }
  }, []);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  return { settings, loaded, error, retry, updateSettings };
}
