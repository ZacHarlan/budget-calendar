import { useEffect, useState } from 'react';
import { type AboutInfo, getAbout, getDiagnostics } from '../services/dataService';

/**
 * Settings › About: the version and where the data is, and the diagnostics
 * report — fetched only when asked for, copied for the user to paste, and
 * shown so they can see what they'd share.
 */
export function useAbout(): {
  about: AboutInfo | null;
  /** Why the version and folder couldn't be loaded, if they couldn't. */
  loadError: string | null;
  retry: () => void;
  report: string | null;
  copied: boolean;
  error: string | null;
  copyDiagnostics: () => Promise<void>;
} {
  const [about, setAbout] = useState<AboutInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [report, setReport] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoadError(null);
    getAbout().then(
      (next) => alive && setAbout(next),
      (caught: unknown) => alive && setLoadError(caught instanceof Error ? caught.message : 'It couldn’t be reached.'),
    );
    return () => {
      alive = false;
    };
  }, [attempt]);

  return {
    about,
    loadError,
    retry: () => setAttempt((n) => n + 1),
    report,
    copied,
    error,
    async copyDiagnostics() {
      setError(null);
      setCopied(false);
      try {
        const text = await getDiagnostics();
        setReport(text);
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
        } catch {
          // No clipboard here: the report is shown below to copy by hand.
        }
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'The report couldn’t be made.');
      }
    },
  };
}
