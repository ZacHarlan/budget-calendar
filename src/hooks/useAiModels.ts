import { useEffect, useState } from 'react';
import type { AiModelList } from '../types';
import { listAiModels } from '../services/dataService';

/**
 * The models the Settings picker offers, asked for when Settings opens and
 * again whenever `version` changes (a new AI connection). Listing is free (no
 * model is called); when it fails, the picker still shows the model in effect.
 */
export function useAiModels(version = 0): { list: AiModelList | null; error: string | null } {
  const [list, setList] = useState<AiModelList | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setError(null);
    listAiModels().then(
      (next) => alive && setList(next),
      (caught: unknown) => alive && setError(caught instanceof Error ? caught.message : 'Could not load the model list.'),
    );
    return () => {
      alive = false;
    };
  }, [version]);
  return { list, error };
}
