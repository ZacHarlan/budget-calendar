import { useEffect, useState } from 'react';
import { subscribeToDataChanges, subscribeToSettingsChanges } from '../services/dataService';

/**
 * Increments whenever persisted data changes. Data hooks depend on the
 * returned version to re-query after any mutation, from any component.
 */
export function useDataVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => subscribeToDataChanges(() => setVersion((v) => v + 1)), []);
  return version;
}

/** Increments whenever the settings are saved (see changeBus: a separate, cheap channel). */
export function useSettingsVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => subscribeToSettingsChanges(() => setVersion((v) => v + 1)), []);
  return version;
}
