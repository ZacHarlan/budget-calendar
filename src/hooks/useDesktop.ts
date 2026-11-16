import { useEffect, useState } from 'react';
import { type DesktopInfo, getDesktop, setOpenAtLogin } from '../services/dataService';

/**
 * The installed desktop app's own setting: open it when the user logs in to
 * the computer (on by default). Saved at once — the computer is told then —
 * and absent anywhere but the desktop app.
 */
export function useDesktop(): { info: DesktopInfo | null; error: string | null; setOpenAtLogin: (on: boolean) => Promise<void> } {
  const [info, setInfo] = useState<DesktopInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    getDesktop().then(
      (next) => alive && setInfo(next),
      () => alive && setInfo({ desktop: false }),
    );
    return () => {
      alive = false;
    };
  }, []);
  return {
    info,
    error,
    async setOpenAtLogin(on) {
      setError(null);
      try {
        setInfo(await setOpenAtLogin(on));
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'That didn’t work.');
      }
    },
  };
}
