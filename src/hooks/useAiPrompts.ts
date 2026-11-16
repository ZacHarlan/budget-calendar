import { useCallback, useEffect, useState } from 'react';
import type { AiPromptsConfig, AiPromptTexts } from '../types';
import { getAiPrompts, saveAiPrompts } from '../services/dataService';
import { editedPrompts } from '../services/aiModels';

/**
 * Settings › AI › Prompts: the four editable prompts' built-in text, the rules
 * the app always adds, and the user's saved versions — loaded when Settings
 * opens, and saved on their own (apart from the other settings) when Save is
 * pressed. Only real edits are stored, so a prompt left as built (or blanked)
 * follows the built-in one.
 */
export function useAiPrompts(): {
  config: AiPromptsConfig | null;
  error: string | null;
  save: (texts: AiPromptTexts) => Promise<void>;
} {
  const [config, setConfig] = useState<AiPromptsConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    getAiPrompts().then(
      (next) => alive && setConfig(next),
      (caught: unknown) => alive && setError(caught instanceof Error ? caught.message : 'Could not load the prompts.'),
    );
    return () => {
      alive = false;
    };
  }, []);
  const save = useCallback(
    async (texts: AiPromptTexts) => {
      const { saved } = await saveAiPrompts(editedPrompts(texts, config?.prompts ?? []) ?? {});
      setConfig((current) => current && { ...current, saved });
    },
    [config],
  );
  return { config, error, save };
}
