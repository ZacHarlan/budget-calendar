import { useCallback, useEffect, useState } from 'react';
import type { AttentionProblem } from '../types';
import { getAttention } from '../services/dataService';
import { useDataVersion, useSettingsVersion } from './useDataVersion';

/**
 * What has stopped working (the daily email, the AI key, the bank, backups),
 * for the notice under the header. Asked when the app opens, when settings
 * are saved (a new key, a test email), when data changes (a sync finished)
 * and when the window comes back into focus — never on a timer.
 *
 * Hide lasts for this visit only: it is page state, never stored (the app
 * keeps nothing in the browser), so a problem still there is shown again
 * next time the app is opened.
 */
export function useAttention(): { problems: AttentionProblem[]; hide: (id: string) => void } {
  const dataVersion = useDataVersion();
  const settingsVersion = useSettingsVersion();
  const [focusCount, setFocusCount] = useState(0);
  const [problems, setProblems] = useState<AttentionProblem[]>([]);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    const onFocus = () => setFocusCount((n) => n + 1);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  useEffect(() => {
    let alive = true;
    getAttention().then(
      (next) => alive && setProblems(next),
      // Not being able to ask is not itself a problem to show: the last answer stays.
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [dataVersion, settingsVersion, focusCount]);

  const hide = useCallback((id: string) => setHidden((before) => new Set(before).add(id)), []);

  return { problems: problems.filter((problem) => !hidden.has(problem.id)), hide };
}
