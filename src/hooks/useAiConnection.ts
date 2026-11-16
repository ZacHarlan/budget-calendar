import { useCallback, useEffect, useRef, useState } from 'react';
import type { AiProviderName } from '../types';
import { type AiConnectionStatus, getAiStatus, removeAiConnection, saveAiConnection } from '../services/dataService';

/**
 * Settings › AI connection: which service the app uses (the Anthropic API,
 * OpenAI, or Claude on Amazon Bedrock) and which services have a key saved. A
 * key goes to the server and is never read back; the server checks it with a
 * free model listing before saving, so a wrong one is caught when it's
 * entered and never replaces one that works. `version` moves on every change,
 * so the model list can be fetched again.
 */
export function useAiConnection(): {
  status: AiConnectionStatus | null;
  /** Why the last save didn't (fully) work out. */
  problem: string | null;
  error: string | null;
  busy: boolean;
  version: number;
  /** True when the server saved something (the key field can be cleared). */
  save: (input: { provider: AiProviderName; apiKey?: string; region?: string; use?: boolean }) => Promise<boolean>;
  remove: (provider: AiProviderName) => Promise<void>;
} {
  const [status, setStatus] = useState<AiConnectionStatus | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  // State updates are asynchronous: Enter and a click together would pass a `busy` check twice. A ref cannot.
  const inFlight = useRef(false);

  useEffect(() => {
    let alive = true;
    getAiStatus().then(
      ({ provider, serviceName, configured, savedKeys, model, modelName, region }) =>
        alive && setStatus({ provider, serviceName, configured, savedKeys, model, modelName, region }),
      (caught: unknown) => alive && setError(caught instanceof Error ? caught.message : 'Could not load the AI connection.'),
    );
    return () => {
      alive = false;
    };
  }, []);

  const run = useCallback(async <T,>(work: () => Promise<T>, failure: string): Promise<T | null> => {
    if (inFlight.current) return null;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setProblem(null);
    try {
      return await work();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : failure);
      return null;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, []);

  const save = useCallback(
    async (input: { provider: AiProviderName; apiKey?: string; region?: string; use?: boolean }) => {
      const result = await run(() => saveAiConnection(input), 'Could not save the AI connection.');
      if (!result) return false;
      setStatus(result.status);
      setProblem(result.problem ?? null);
      if (result.saved) setVersion((n) => n + 1);
      return result.saved;
    },
    [run],
  );

  const remove = useCallback(
    async (provider: AiProviderName) => {
      const result = await run(() => removeAiConnection(provider), 'Could not remove the key.');
      if (!result) return;
      setStatus(result.status);
      setVersion((n) => n + 1);
    },
    [run],
  );

  return { status, problem, error, busy, version, save, remove };
}
