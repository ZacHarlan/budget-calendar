import { type KeyboardEvent, useState } from 'react';
import type { AiPromptsConfig, AiPromptTexts, AiProviderName } from '../../types';
import type { useAiConnection } from '../../hooks/useAiConnection';
import { useAiModels } from '../../hooks/useAiModels';
import { useChatConfig } from '../../hooks/useChat';
import { Field, PrimaryButton, SecondaryButton, SelectInput, TextInput } from '../ui/formControls';

/*
 * Settings › AI: the connection (service and key), the model, the chat's
 * instructions and the four editable prompts. The connection saves on its
 * own; the rest is saved with the Settings form.
 */

const SERVICES: { id: AiProviderName; name: string; keyLabel: string; keyNoun: string; placeholder: string; keyUrl: string; where: string }[] = [
  { id: 'anthropic', name: 'Anthropic API (Claude)', keyLabel: 'Anthropic API key', keyNoun: 'an Anthropic API key', placeholder: 'sk-ant-…', keyUrl: 'https://console.anthropic.com/settings/keys', where: 'console.anthropic.com › API keys' },
  { id: 'openai', name: 'OpenAI', keyLabel: 'OpenAI API key', keyNoun: 'an OpenAI API key', placeholder: 'sk-…', keyUrl: 'https://platform.openai.com/api-keys', where: 'platform.openai.com › API keys' },
  { id: 'bedrock', name: 'Amazon Bedrock (Claude)', keyLabel: 'Bedrock API key', keyNoun: 'a Bedrock API key', placeholder: 'ABSK…', keyUrl: 'https://console.aws.amazon.com/bedrock/home#/api-keys', where: 'the AWS console › Bedrock › API keys' },
];

/**
 * Which AI service reads the reports, receipts and chat, and its key. Saved
 * on its own (straight to the server, which checks the key with a free model
 * listing, keeps it, and never sends it back). The button does one of three
 * things, and only when it can work: save a new key, switch to a service
 * whose key is saved, or save Bedrock's region.
 */
export function AiConnectionSection({ connection }: { connection: ReturnType<typeof useAiConnection> }) {
  const { status, problem, error, busy, save, remove } = connection;
  const [chosen, setChosen] = useState<AiProviderName | null>(null);
  const [key, setKey] = useState('');
  const [region, setRegion] = useState<string | null>(null);
  /** What the last save did, when it worked. */
  const [done, setDone] = useState<string | null>(null);
  // Nothing set up yet: offer the recommended service, not the server's fallback.
  const provider = chosen ?? (status?.configured ? status.provider : 'anthropic');
  const service = SERVICES.find((candidate) => candidate.id === provider)!;
  const keySaved = status?.savedKeys.includes(provider) ?? false;
  const inUse = status?.configured === true && status.provider === provider;
  const regionNow = (region ?? status?.region ?? 'us-east-1').trim();
  const typed = key.trim() !== '';
  const action = !status
    ? null
    : typed
      ? 'Save key'
      : keySaved && !inUse
        ? 'Use this service'
        : keySaved && provider === 'bedrock' && regionNow !== status.region
          ? 'Save region'
          : null;

  const submit = async () => {
    if (!action || busy) return;
    setDone(null);
    const saved = await save({ provider, ...(typed && { apiKey: key.trim() }), ...(provider === 'bedrock' && { region: regionNow }) });
    if (saved) {
      setKey('');
      setRegion(null);
      setDone(typed ? 'Connected — the key works.' : 'Saved — the connection works.');
    }
  };
  /** Enter saves this, not the whole Settings form. */
  const onEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    void submit();
  };

  return (
    <fieldset className="flex flex-col gap-2 rounded-lg bg-slate-50 p-3">
      <legend className="sr-only">AI connection</legend>
      <p className="text-sm text-slate-700">
        <span className="font-medium text-slate-800">AI connection: </span>
        {!status
          ? 'checking…'
          : status.configured
            ? `${SERVICES.find((candidate) => candidate.id === status.provider)!.name}, using ${status.modelName}.`
            : 'not set up — AI reports, the chat and receipt reading need one.'}
      </p>
      <div role="radiogroup" aria-label="AI service" className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-700">
        {SERVICES.map((candidate) => (
          <label key={candidate.id} className="flex items-center gap-1.5">
            <input
              type="radio"
              name="ai-service"
              checked={provider === candidate.id}
              onChange={() => {
                setChosen(candidate.id);
                setDone(null);
              }}
            />
            {candidate.name}
            {candidate.id === 'anthropic' && <span className="text-xs text-slate-500">(recommended)</span>}
          </label>
        ))}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1">
          <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">{service.keyLabel}</span>
          <TextInput
            type="password"
            autoComplete="off"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={onEnter}
            placeholder={keySaved ? 'Saved — paste a new key to replace it' : service.placeholder}
          />
        </label>
        {provider === 'bedrock' && (
          <label className="w-36">
            <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">AWS region</span>
            <TextInput value={region ?? status?.region ?? 'us-east-1'} onChange={(e) => setRegion(e.target.value)} onKeyDown={onEnter} />
          </label>
        )}
        <PrimaryButton disabled={busy || !action} onClick={() => void submit()}>
          {busy ? 'Checking…' : (action ?? 'Use this service')}
        </PrimaryButton>
        {keySaved && (
          <SecondaryButton disabled={busy} onClick={() => void remove(provider)}>
            Remove key
          </SecondaryButton>
        )}
      </div>
      {status && !typed && !keySaved && (
        // A warning only when it matters (switching away from a working service); with nothing set up yet it's just the next step.
        <p className={`text-xs ${status.configured ? 'text-amber-700' : 'text-slate-600'}`}>
          {status.configured ? `Paste ${service.keyNoun} to switch — none is saved for ${service.name}.` : `Paste ${service.keyNoun} to connect.`}
        </p>
      )}
      <p className="text-xs text-slate-500">
        Get a key at{' '}
        <a href={service.keyUrl} target="_blank" rel="noreferrer" className="text-indigo-700 underline">
          {service.where}
        </a>
        . Usage is billed to that account. The key stays on this computer — it's never shown again or sent anywhere but {service.name.replace(/ \(.*/, '')}.
        {provider === 'openai' && ' The app was written with Claude in mind; OpenAI works, Claude does best.'}
      </p>
      <p className="text-xs text-slate-500">
        What the AI sees: masked descriptions and totals for reports, the transactions a chat question needs, and receipt pictures you save — never
        account numbers or your name.
      </p>
      {done && !problem && (
        <p role="status" className="text-sm text-emerald-700">
          {done}
        </p>
      )}
      {(problem || error) && (
        <p role="alert" className="text-sm text-rose-600">
          {problem ?? error}
        </p>
      )}
    </fieldset>
  );
}

/** The user's own instructions for the chat, added after the app's built-in ones (which keep it looking figures up). */
export function ChatInstructionsField({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  const { builtInPrompt, maxLength } = useChatConfig();
  return (
    <div className="flex flex-col gap-1">
      <Field label="Chat instructions">
        <textarea
          aria-label="Chat instructions"
          rows={5}
          value={value}
          maxLength={maxLength}
          onChange={(event) => onChange(event.target.value)}
          placeholder="e.g. Be blunt. Flag anything over $200 that isn't a bill. We're saving for a house by next summer."
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
        />
      </Field>
      <p className="text-xs text-slate-500">
        Tone, what to focus on, how to format answers — for every conversation, from the next question. {value.length.toLocaleString()} /{' '}
        {maxLength.toLocaleString()}
      </p>
      {builtInPrompt && (
        <details className="text-xs text-slate-600">
          <summary className="cursor-pointer select-none font-medium">The app&apos;s built-in instructions (always first)</summary>
          <pre className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap rounded bg-slate-50 p-2">{builtInPrompt}</pre>
        </details>
      )}
    </div>
  );
}

/**
 * The other four AI jobs' prompts, each editable in full. The user's version
 * replaces the built-in instructions; the rules shown under each are added by
 * the app whatever the instructions say, so an edit can't break the job.
 */
export function AiPromptsField({
  config,
  error,
  texts,
  onChange,
}: {
  config: AiPromptsConfig | null;
  error: string | null;
  texts: AiPromptTexts;
  onChange: (texts: AiPromptTexts) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-xs font-medium uppercase tracking-wide text-slate-500">Prompts</span>
      <p className="text-xs text-slate-500">
        What the AI is told for each job outside the chat. Your version replaces the built-in one; the app&apos;s rules (exact figures, privacy, the
        answer&apos;s format) are always added after it. Saved with Save.
      </p>
      {error && (
        <p role="alert" className="text-xs text-rose-600">
          {error}
        </p>
      )}
      {config?.prompts.map((prompt) => {
        const text = texts[prompt.id] ?? prompt.builtIn;
        const blank = text.trim() === '';
        const changed = !blank && text.trim() !== prompt.builtIn.trim();
        return (
          <details key={prompt.id} className="rounded-lg border border-slate-200 px-3 py-2">
            <summary className="cursor-pointer select-none text-sm font-medium text-slate-800">
              {prompt.name}
              {changed && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-800">Edited</span>}
            </summary>
            <div className="mt-2 flex flex-col gap-2">
              <p className="text-xs text-slate-500">{prompt.usedFor}</p>
              <textarea
                aria-label={`${prompt.name} prompt`}
                rows={10}
                value={text}
                maxLength={config.maxLength}
                onChange={(event) => onChange({ ...texts, [prompt.id]: event.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs leading-relaxed focus:border-indigo-500 focus:outline-none"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-slate-500">
                  {blank ? 'Empty: the built-in prompt is used. ' : ''}
                  {text.length.toLocaleString()} / {config.maxLength.toLocaleString()}
                </span>
                {(changed || blank) && (
                  <SecondaryButton onClick={() => onChange({ ...texts, [prompt.id]: undefined })}>Reset to built-in</SecondaryButton>
                )}
              </div>
              <p className="text-xs font-medium text-slate-600">Always added by the app:</p>
              <pre className="whitespace-pre-wrap rounded bg-slate-50 p-2 text-xs text-slate-600">{prompt.rules}</pre>
            </div>
          </details>
        );
      })}
    </div>
  );
}

/** Which model does the AI work: the service's default, or one it offers. */
export function AiModelPicker({ value, onChange, version }: { value: string; onChange: (model: string) => void; version: number }) {
  const { list, error } = useAiModels(version);
  const defaultName = list?.models.find((model) => model.id === list.defaultModel)?.name ?? list?.defaultModel;
  const options = list?.models ?? [];
  const note = error ?? list?.problem;
  return (
    <div>
      <Field label="AI model">
        <SelectInput value={value} onChange={(e) => onChange(e.target.value)} disabled={!list && !error}>
          <option value="">{defaultName ? `Default — ${defaultName}` : 'Default'}</option>
          {options.map((model) => (
            <option key={model.id} value={model.id}>
              {model.name}
            </option>
          ))}
          {value && !options.some((model) => model.id === value) && <option value={value}>{value}</option>}
        </SelectInput>
      </Field>
      <p className="mt-1 text-xs text-slate-500">
        Used for reports, chat and categorizing, from the next request on. Larger models write sharper analysis and cost more per
        request.
      </p>
      {note && <p className="mt-1 text-xs text-amber-700">{note}</p>}
    </div>
  );
}
