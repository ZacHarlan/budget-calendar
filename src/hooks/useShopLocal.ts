import { useCallback, useEffect, useState } from 'react';
import type { PriceTolerance, ShopLocalArea, ShopLocalSettings, ShopLocalStatus } from '../types';
import { getShopLocalStatus, locateShoppingArea, refreshShopLocalStores, runShopLocal, saveAiConnection } from '../services/dataService';
import { DEFAULT_SHOP_LOCAL, MAX_MONTHLY_LOOKUPS, RADIUS_CHOICES, TOLERANCES } from '../services/shopLocalSettings';

/**
 * Settings › Shop Local: what it's doing, and the few things a person asks of
 * it — find the shopping area (OpenStreetMap, only on Find), look the stores
 * up, run the lookups now, and save the Anthropic key web search needs
 * (without switching the AI service the rest of the app uses).
 */
export function useShopLocal(): {
  status: ShopLocalStatus | null;
  error: string | null;
  busy: boolean;
  defaults: ShopLocalSettings;
  radiusChoices: readonly number[];
  tolerances: { id: PriceTolerance; label: string }[];
  maxLookups: number;
  /** The place for what was typed, or null (with the reason in `error`). */
  locate: (query: string) => Promise<ShopLocalArea | null>;
  /** The status after it (null when it failed: the reason is in `error`). */
  findStores: () => Promise<ShopLocalStatus | null>;
  runNow: () => Promise<ShopLocalStatus | null>;
  /** Saves an Anthropic API key for web search only; true once saved. */
  saveSearchKey: (apiKey: string) => Promise<boolean>;
} {
  const [status, setStatus] = useState<ShopLocalStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => getShopLocalStatus().then(setStatus, () => undefined), []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const run = useCallback(async <T,>(work: () => Promise<T>, failure: string): Promise<T | null> => {
    setBusy(true);
    setError(null);
    try {
      return await work();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : failure);
      return null;
    } finally {
      setBusy(false);
    }
  }, []);

  return {
    status,
    error,
    busy,
    defaults: DEFAULT_SHOP_LOCAL,
    radiusChoices: RADIUS_CHOICES,
    tolerances: TOLERANCES,
    maxLookups: MAX_MONTHLY_LOOKUPS,
    locate: (query) => run(() => locateShoppingArea(query), 'That place could not be looked up.'),
    findStores: async () => {
      const next = await run(refreshShopLocalStores, 'The stores could not be looked up.');
      if (next) setStatus(next);
      return next;
    },
    runNow: async () => {
      const next = await run(runShopLocal, 'The lookups could not run.');
      if (next) setStatus(next);
      return next;
    },
    saveSearchKey: async (apiKey) => {
      const result = await run(() => saveAiConnection({ provider: 'anthropic', apiKey, use: false }), 'The key could not be saved.');
      if (result && !result.saved) setError(result.problem ?? 'The key was not saved.');
      await reload();
      return result?.saved ?? false;
    },
  };
}
