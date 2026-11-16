import { useState } from 'react';
import type { AiPromptTexts, AlertSettings, AppSettings, CalSettings, ShopLocalSettings as ShopLocalChoices, UnsavedAlertSettings } from '../../types';
import { useAiConnection } from '../../hooks/useAiConnection';
import { useAiPrompts } from '../../hooks/useAiPrompts';
import { useCalRules } from '../../hooks/useCal';
import { useAlertFormRules } from '../../hooks/useEmailAlerts';
import { useSettings } from '../../hooks/useSettings';
import { useShopLocal } from '../../hooks/useShopLocal';
import { centsToDollarString, parseDollarsToCents } from '../../services/money';
import { Modal } from '../ui/Modal';
import { Field, PrimaryButton, SecondaryButton, TextInput } from '../ui/formControls';
import { AiConnectionSection, AiModelPicker, AiPromptsField, ChatInstructionsField } from './AiSettings';
import { BankSettings } from './BankSettings';
import { CalFields, CalPicture } from './CalSettings';
import { AboutSection } from './AboutSection';
import { DataSection } from './DataSection';
import { DesktopFields } from './DesktopFields';
import { ReceiptsFolderField } from './ReceiptsFolderField';
import { EmailAlertsSection } from './EmailAlertsSection';
import { ShopLocalSettings } from './ShopLocalSettings';

export function SettingsModal({ onClose }: { onClose: () => void }) {
  const { settings, loaded, error, retry, updateSettings } = useSettings();
  return (
    <Modal title="Settings" onClose={onClose} wide>
      {/* The form starts from the saved settings, never the placeholder, so Save can't overwrite them. */}
      {loaded ? (
        <SettingsForm initial={settings} save={updateSettings} onClose={onClose} />
      ) : error ? (
        <div role="alert" className="flex flex-col items-start gap-2 text-sm text-rose-700">
          <p>The settings could not be loaded: {error}</p>
          <SecondaryButton onClick={retry}>Try again</SecondaryButton>
        </div>
      ) : (
        <p className="text-sm text-slate-500">Loading…</p>
      )}
    </Modal>
  );
}

function SettingsForm({ initial, save, onClose }: { initial: AppSettings; save: (next: AppSettings) => Promise<void>; onClose: () => void }) {
  const { defaults, readRecipients } = useAlertFormRules();
  const [threshold, setThreshold] = useState(centsToDollarString(initial.lowBalanceThresholdCents));
  const [autoCategorize, setAutoCategorize] = useState(initial.autoCategorize !== false);
  /** '' = the service's default model. */
  const [aiModel, setAiModel] = useState(initial.aiModel ?? '');
  const [chatInstructions, setChatInstructions] = useState(initial.chatInstructions ?? '');
  const calRules = useCalRules();
  const [cal, setCal] = useState<CalSettings>({ ...calRules.defaults, ...initial.cal });
  /** Saved only once touched, so an untouched form never writes Cal's defaults. */
  const [calTouched, setCalTouched] = useState(false);
  /** undefined = the default interval. */
  const [autoSyncHours, setAutoSyncHours] = useState<number | undefined>(initial.autoSyncHours);
  const [receiptsFolder, setReceiptsFolder] = useState(initial.receiptsFolder ?? '');
  /** The prompts as edited on screen — null until one is touched (then they are saved too, on their own). */
  const [aiPrompts, setAiPrompts] = useState<AiPromptTexts | null>(null);
  const prompts = useAiPrompts();
  const connection = useAiConnection();
  const [alerts, setAlerts] = useState<AlertSettings>({ ...defaults, ...initial.alerts });
  const shop = useShopLocal();
  const [shopLocal, setShopLocal] = useState<ShopLocalChoices>({ ...shop.defaults, ...initial.shopLocal });
  /** Shop Local is saved only once touched, so an untouched form never writes its defaults. */
  const [shopLocalTouched, setShopLocalTouched] = useState(false);
  const [recipients, setRecipients] = useState<string[]>(initial.alerts?.recipients ?? []);
  /** An address typed into the Add box but not added yet. */
  const [draft, setDraft] = useState('');
  /** Anything changed since the dialog opened? (Cancel discards it.) */
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const edited = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setDirty(true);
  };

  /** The form's values, checked; null (with the reason shown) when something cannot be used. */
  const read = (): { thresholdCents: number; alerts: AlertSettings } | null => {
    const cents = parseDollarsToCents(threshold);
    if (cents === null) {
      setError('Enter a valid dollar amount.');
      return null;
    }
    const calProblem = calTouched ? calRules.nameProblem(cal.name) : null;
    if (calProblem) {
      setError(calProblem);
      return null;
    }
    // An address typed but not yet added still counts: nobody expects Save to drop it.
    const sendingTo = readRecipients([...recipients, draft].join(', '));
    if ('problem' in sendingTo) {
      setError(sendingTo.problem);
      return null;
    }
    setError(null);
    return { thresholdCents: cents, alerts: { ...alerts, recipients: sendingTo.recipients.length > 0 ? sendingTo.recipients : undefined } };
  };

  /** Saves the form; false (with the reason shown) when it can't. */
  const persist = async (): Promise<boolean> => {
    const values = read();
    if (!values) return false;
    try {
      await save({
        ...initial,
        lowBalanceThresholdCents: values.thresholdCents,
        autoCategorize,
        aiModel: aiModel || undefined,
        chatInstructions: chatInstructions.trim() || undefined,
        autoSyncHours,
        receiptsFolder: receiptsFolder.trim() || undefined,
        alerts: values.alerts,
        shopLocal: shopLocalTouched ? shopLocal : initial.shopLocal,
        cal: calTouched ? { ...cal, name: cal.name.trim() } : initial.cal,
      });
      if (aiPrompts) await prompts.save(aiPrompts);
      setDirty(false);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Saving failed.');
      return false;
    }
  };

  /** What a test email uses: the values on screen, without saving them. */
  const unsaved = (): UnsavedAlertSettings | null => {
    const values = read();
    return values && { alerts: values.alerts, lowBalanceThresholdCents: values.thresholdCents };
  };

  return (
    <form
      // The form checks its own values (read()); a half-typed address in a setup box must not block Save.
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void persist().then((ok) => ok && onClose());
      }}
      className="flex flex-col gap-3"
    >
      <h3 className="text-sm font-semibold text-slate-800">General</h3>
      <Field label="Low balance threshold ($)">
        <TextInput inputMode="decimal" value={threshold} onChange={(e) => edited(setThreshold)(e.target.value)} />
      </Field>
      <p className="text-xs text-slate-500">
        When the projected balance ends a day below this amount, that day's total renders red (its entries keep
        their colors); entries on the days in between render red until the day the balance recovers. Below zero
        adds a warning icon.
      </p>
      <DesktopFields />

      <div className="mt-2 flex flex-col gap-3 border-t border-slate-200 pt-3">
        <h3 className="text-sm font-semibold text-slate-800">Bank</h3>
        <BankSettings autoSyncHours={autoSyncHours} onAutoSyncChange={edited(setAutoSyncHours)} />
      </div>

      <div className="mt-2 flex flex-col gap-3 border-t border-slate-200 pt-3">
        <h3 className="text-sm font-semibold text-slate-800">AI</h3>
        <AiConnectionSection connection={connection} />
        <AiModelPicker value={aiModel} onChange={edited(setAiModel)} version={connection.version} />
        <ChatInstructionsField value={chatInstructions} onChange={edited(setChatInstructions)} />
        <CalFields
          value={cal}
          onChange={edited((next: CalSettings) => {
            setCal(next);
            setCalTouched(true);
          })}
        />
        <CalPicture />
        <AiPromptsField config={prompts.config} error={prompts.error} texts={aiPrompts ?? prompts.config?.saved ?? {}} onChange={edited(setAiPrompts)} />
      <label className="flex items-start gap-2 text-sm text-slate-700">
        <input type="checkbox" className="mt-0.5" checked={autoCategorize} onChange={(e) => edited(setAutoCategorize)(e.target.checked)} />
        <span>
          Categorize new transactions automatically after each bank sync
          <span className="block text-xs text-slate-500">
            Only kinds of transaction the AI has never seen are sent, in the background after the sync — usually a handful a day, at most
            two small batches per sync.
          </span>
        </span>
      </label>
      </div>

      <EmailAlertsSection
        alerts={alerts}
        onChange={edited(setAlerts)}
        recipients={recipients}
        draft={draft}
        onDraftChange={setDraft}
        onAdd={() => {
          const next = readRecipients([...recipients, draft].join(', '));
          if ('problem' in next) {
            setError(next.problem);
            return;
          }
          setError(null);
          setDraft('');
          edited(setRecipients)(next.recipients);
        }}
        onRemove={(address) => edited(setRecipients)(recipients.filter((other) => other !== address))}
        dirty={dirty}
        persist={persist}
        unsaved={unsaved}
      />

      <ReceiptsFolderField value={receiptsFolder} onChange={edited(setReceiptsFolder)} />

      <div className="mt-2 flex flex-col gap-3 border-t border-slate-200 pt-3">
        <h3 className="text-sm font-semibold text-slate-800">Shop Local</h3>
        <ShopLocalSettings
          value={shopLocal}
          onChange={(next) => {
            edited(setShopLocal)(next);
            setShopLocalTouched(true);
          }}
          shop={shop}
          saveFirst={async () => !shopLocalTouched || !dirty || persist()}
        />
      </div>

      <div className="mt-2 flex flex-col gap-3 border-t border-slate-200 pt-3">
        <h3 className="text-sm font-semibold text-slate-800">Your data</h3>
        <DataSection />
      </div>

      <div className="mt-2 flex flex-col gap-3 border-t border-slate-200 pt-3">
        <h3 className="text-sm font-semibold text-slate-800">About</h3>
        <AboutSection />
      </div>

      {error && (
        <p role="alert" className="text-sm text-rose-600">
          {error}
        </p>
      )}
      <div className="mt-2 flex justify-end gap-2">
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
        <PrimaryButton type="submit">Save</PrimaryButton>
      </div>
    </form>
  );
}
