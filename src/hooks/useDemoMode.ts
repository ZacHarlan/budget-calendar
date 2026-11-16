import { useCallback, useEffect, useState } from 'react';
import { setDemoData } from '../services/dataService';

/**
 * Demo mode shows a made-up household instead of the user's own (the server
 * keeps it in a separate database), so the app can be shown — or tried —
 * without anyone's real money on screen. It lives in the address (`?demo`):
 * known before the first request (so real data is never fetched by a demo
 * page), it survives a reload, and a demo link can be shared.
 */
export function useDemoMode(): { demo: boolean; toggleDemo: () => void } {
  const [demo, setDemo] = useState(() => {
    const on = new URLSearchParams(window.location.search).has('demo');
    setDemoData(on);
    return on;
  });

  useEffect(() => {
    const url = new URL(window.location.href);
    if (demo === url.searchParams.has('demo')) return;
    if (demo) url.searchParams.set('demo', '');
    else url.searchParams.delete('demo');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search.replace(/=$|=(?=&)/g, '')}${url.hash}`);
  }, [demo]);

  const toggleDemo = useCallback(
    () =>
      setDemo((on) => {
        // Before the app remounts on the other dataset, so its first requests already ask for it.
        setDemoData(!on);
        return !on;
      }),
    [],
  );
  return { demo, toggleDemo };
}
