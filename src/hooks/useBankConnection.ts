import { useCallback, useEffect, useRef, useState } from 'react';
import type { SimplefinStatus } from '../types';
import { connectBank, disconnectBank, getSimplefinStatus } from '../services/dataService';

/**
 * Settings › Bank: whether the bank is connected, and connecting with a
 * SimpleFIN setup token (claimed by the server at once — one of SimpleFIN's
 * ~24 daily requests, spent only on this explicit click) or disconnecting.
 * Neither the token nor the connection's address ever comes back here.
 */
export function useBankConnection(): {
  status: SimplefinStatus | null;
  error: string | null;
  busy: boolean;
  /** True when the bank is now connected. */
  connect: (token: string) => Promise<boolean>;
  disconnect: () => Promise<void>;
} {
  const [status, setStatus] = useState<SimplefinStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A double click (or Enter and a click) must not claim the single-use token twice.
  const inFlight = useRef(false);

  useEffect(() => {
    let alive = true;
    getSimplefinStatus().then(
      (next) => alive && setStatus(next),
      (caught: unknown) => alive && setError(caught instanceof Error ? caught.message : 'Could not load the bank connection.'),
    );
    return () => {
      alive = false;
    };
  }, []);

  const run = useCallback(async (work: () => Promise<SimplefinStatus>, failure: string): Promise<SimplefinStatus | null> => {
    if (inFlight.current) return null;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const next = await work();
      setStatus(next);
      return next;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : failure);
      return null;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, []);

  const connect = useCallback(async (token: string) => (await run(() => connectBank(token), 'Could not connect the bank.'))?.connected === true, [run]);
  const disconnect = useCallback(async () => {
    await run(disconnectBank, 'Could not disconnect the bank.');
  }, [run]);

  return { status, error, busy, connect, disconnect };
}
