import { useEffect, useState } from 'react';
import { getReceipts } from '../services/dataService';

/**
 * Settings › Receipts: whether this computer reads receipts from a folder (a
 * Mac), and which folder it reads now — the setting, else the default.
 */
export function useReceiptsFolder(): { available: boolean; current: string | null } {
  const [state, setState] = useState<{ available: boolean; current: string | null }>({ available: false, current: null });
  useEffect(() => {
    let alive = true;
    getReceipts().then(
      ({ status }) => alive && setState({ available: status.folderAvailable, current: status.folderPath ?? null }),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, []);
  return state;
}
