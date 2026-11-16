/**
 * Minimal pub/sub used to notify the UI that persisted state changed. Two
 * channels, because they cost very different amounts to react to: data
 * (accounts, transactions, rules) makes hooks re-query their rows, while a
 * settings save only makes settings readers re-read one small record —
 * turning a forecast proposal off must not reload the whole history.
 */

type Listener = () => void;

const dataListeners = new Set<Listener>();
const settingsListeners = new Set<Listener>();

const subscribe = (listeners: Set<Listener>, listener: Listener): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function subscribeToDataChanges(listener: Listener): () => void {
  return subscribe(dataListeners, listener);
}

export function notifyDataChanged(): void {
  for (const listener of dataListeners) listener();
}

export function subscribeToSettingsChanges(listener: Listener): () => void {
  return subscribe(settingsListeners, listener);
}

export function notifySettingsChanged(): void {
  for (const listener of settingsListeners) listener();
}
