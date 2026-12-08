import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { AiPromptTexts, AlertSettings, AppSettings, CalSettings, ShopLocalSettings as ShopLocalChoices, UnsavedAlertSettings } from '../../types';
import { useAiConnection } from '../../hooks/useAiConnection';
import { useAiPrompts } from '../../hooks/useAiPrompts';
import { useCalRules } from '../../hooks/useCal';
import { useAlertFormRules } from '../../hooks/useEmailAlerts';
import { useSettings } from '../../hooks/useSettings';
import { useShopLocal } from '../../hooks/useShopLocal';
import { useReceiptsFolder } from '../../hooks/useReceiptsFolder';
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

/**
 * Settings, one section at a time: a list of sections down the side (across
 * the top in a narrow window) and the chosen one beside it. It is still ONE
 * form — every section stays mounted, so Save writes them all and nothing
 * typed in one is lost by looking at another. Other screens open it at the
 * section they mean (`section`), so "change it in Settings" is one click.
 */
export type SettingsSection = 'general' | 'accounts' | 'bank' | 'ai' | 'chat' | 'email' | 'receipts' | 'shop' | 'data' | 'about';

const SECTION_LABELS: Record<SettingsSection, string> = {
  general: 'General',
  accounts: 'Accounts',
  bank: 'Bank',
  ai: 'AI',
  chat: 'Chat', // + the chat's name, which people can change (see `labels`)
  email: 'Email alerts',
  receipts: 'Receipts',
  shop: 'Shop Local',
  data: 'Your data',
  about: 'About',
};

export function SettingsModal({
  onClose,
  section = 'general',
  onManageAccounts,
}: {
  onClose: () => void;
  /** The section to open on. */
  section?: SettingsSection;
  /** Opens the Accounts dialog (in place of Settings). */
  onManageAccounts?: () => void;
}) {
  const { settings, loaded, error, retry, updateSettings } = useSettings();
  return (
    <Modal title="Settings" onClose={onClose} wide>
      {/* The form starts from the saved settings, never the placeholder, so Save can't overwrite them. */}
      {loaded ? (
        <SettingsForm initial={settings} save={updateSettings} onClose={onClose} opening={section} onManageAccounts={onManageAccounts} />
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

function SettingsForm({
  initial,
  save,
  onClose,
  opening,
  onManageAccounts,
}: {
  initial: AppSettings;
  save: (next: AppSettings) => Promise<void>;
  onClose: () => void;
  opening: SettingsSection;
  onManageAccounts?: () => void;
}) {
  const receiptsFolderInfo = useReceiptsFolder();
  const sections = (Object.keys(SECTION_LABELS) as SettingsSection[]).filter(
    (id) => (id !== 'receipts' || receiptsFolderInfo.available) && (id !== 'accounts' || onManageAccounts),
  );
  const [section, setSection] = useState<SettingsSection>(sections.includes(opening) ? opening : 'general');
  const { defaults, readRecipients } = useAlertFormRules();
  const [threshold, setThreshold] = useState(centsToDollarString(initial.lowBalanceThresholdCents));
  const [autoCategorize, setAutoCategorize] = useState(initial.autoCategorize !== false);
  /** '' = the service's default model. */
  const [aiModel, setAiModel] = useState(initial.aiModel ?? '');
  const [chatInstructions, setChatInstructions] = useState(initial.chatInstructions ?? '');
  const calRules = useCalRules();
  const [cal, setCal] = useState<CalSettings>({ ...calRules.defaults, ...initial.cal });
  /** The chat's section carries its name as saved (not as it's being typed): "Chat & Cal", or whatever they call it. */
  const labels: Record<SettingsSection, string> = { ...SECTION_LABELS, chat: `Chat & ${initial.cal?.name?.trim() || calRules.defaults.name}` };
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
      setSection('general');
      setError('Enter the low balance threshold as a dollar amount, like 500 or 500.00.');
      return null;
    }
    const calProblem = calTouched ? calRules.nameProblem(cal.name) : null;
    if (calProblem) {
      setSection('chat');
      setError(calProblem);
      return null;
    }
    // An address typed but not yet added still counts: nobody expects Save to drop it.
    const sendingTo = readRecipients([...recipients, draft].join(', '));
    if ('problem' in sendingTo) {
      setSection('email');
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

  const panel = (id: SettingsSection, children: ReactNode) =>
    sections.includes(id) && (
      <section
        id={`settings-${id}`}
        role="tabpanel"
        aria-labelledby={`settings-tab-${id}`}
        hidden={section !== id}
        // `hidden` alone loses to a display class, so the class says it too.
        className={`${section === id ? 'flex' : 'hidden'} min-w-0 flex-col gap-3`}
      >
        <h3 className="text-base font-semibold text-slate-900">{labels[id]}</h3>
        {children}
      </section>
    );

  return (
    <form
      // The form checks its own values (read()); a half-typed address in a setup box must not block Save.
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void persist().then((ok) => ok && onClose());
      }}
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:gap-6">
        <SectionList sections={sections} labels={labels} current={section} onChoose={setSection} />

        <div className="min-w-0 flex-1">
          {panel(
            'general',
            <>
              <Field label="Low balance threshold ($)">
                <TextInput inputMode="decimal" value={threshold} onChange={(e) => edited(setThreshold)(e.target.value)} />
              </Field>
              <p className="text-xs text-slate-500">
                From today on, a day that ends below this amount shows its total in red, and its entries turn red while the balance stays low.
                Days already past turn red only if the balance went below zero; below zero also adds a warning sign.
              </p>
              <DesktopFields />
            </>,
          )}

          {panel(
            'accounts',
            <>
              <p className="text-sm text-slate-700">Give an account a name you&apos;ll recognize, change its type, delete it, or import its history from a file.</p>
              <div>
                <SecondaryButton
                  onClick={() => {
                    // Opening Accounts closes Settings: keep what was changed here first.
                    if (!dirty) onManageAccounts?.();
                    else void persist().then((ok) => ok && onManageAccounts?.());
                  }}
                >
                  {dirty ? 'Save and open Accounts' : 'Open Accounts'}
                </SecondaryButton>
              </div>
            </>,
          )}

          {panel('bank', <BankSettings autoSyncHours={autoSyncHours} onAutoSyncChange={edited(setAutoSyncHours)} />)}

          {panel(
            'ai',
            <>
              <AiConnectionSection connection={connection} />
              <AiModelPicker value={aiModel} onChange={edited(setAiModel)} version={connection.version} />
              <label className="flex items-start gap-2 text-sm text-slate-700">
                <input type="checkbox" className="mt-0.5" checked={autoCategorize} onChange={(e) => edited(setAutoCategorize)(e.target.checked)} />
                <span>
                  Categorize new transactions automatically after each bank sync
                  <span className="block text-xs text-slate-500">
                    Only kinds of transaction the AI hasn&apos;t seen before are sent — usually a handful a day.
                  </span>
                </span>
              </label>
              <AiPromptsField config={prompts.config} error={prompts.error} texts={aiPrompts ?? prompts.config?.saved ?? {}} onChange={edited(setAiPrompts)} />
            </>,
          )}

          {panel(
            'chat',
            <>
              <ChatInstructionsField value={chatInstructions} onChange={edited(setChatInstructions)} />
              <CalFields
                name={cal.name.trim() || calRules.defaults.name}
                value={cal}
                onChange={edited((next: CalSettings) => {
                  setCal(next);
                  setCalTouched(true);
                })}
              />
              <CalPicture name={cal.name.trim() || calRules.defaults.name} />
            </>,
          )}

          {panel(
            'email',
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
            />,
          )}

          {panel('receipts', <ReceiptsFolderField value={receiptsFolder} onChange={edited(setReceiptsFolder)} />)}

          {panel(
            'shop',
            <ShopLocalSettings
              value={shopLocal}
              onChange={(next) => {
                edited(setShopLocal)(next);
                setShopLocalTouched(true);
              }}
              shop={shop}
              saveFirst={async () => !shopLocalTouched || !dirty || persist()}
            />,
          )}

          {panel('data', <DataSection />)}
          {panel('about', <AboutSection />)}
        </div>
      </div>

      {/* Save stays in reach however long the section is. */}
      <div className="sticky bottom-0 -mx-5 -mb-4 flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 bg-white px-5 py-3">
        {error && (
          <p role="alert" className="mr-auto text-sm text-rose-600">
            {error}
          </p>
        )}
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
        <PrimaryButton type="submit">Save</PrimaryButton>
      </div>
    </form>
  );
}

/**
 * The sections, as tabs: down the side, or across the top (scrolling
 * sideways) in a narrow window. Arrow keys, Home and End move between them.
 */
function SectionList({
  sections,
  labels,
  current,
  onChoose,
}: {
  sections: SettingsSection[];
  labels: Record<SettingsSection, string>;
  current: SettingsSection;
  onChoose: (id: SettingsSection) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const move = (event: KeyboardEvent<HTMLButtonElement>) => {
    const at = sections.indexOf(current);
    const next =
      event.key === 'ArrowDown' || event.key === 'ArrowRight'
        ? sections[(at + 1) % sections.length]
        : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
          ? sections[(at - 1 + sections.length) % sections.length]
          : event.key === 'Home'
            ? sections[0]
            : event.key === 'End'
              ? sections[sections.length - 1]
              : null;
    if (!next) return;
    event.preventDefault();
    onChoose(next);
    list.current?.querySelector<HTMLElement>(`#settings-tab-${next}`)?.focus();
  };
  return (
    <div
      ref={list}
      role="tablist"
      aria-label="Settings sections"
      className="-mx-1 flex shrink-0 gap-1 overflow-x-auto px-1 pb-1 sm:sticky sm:top-0 sm:w-40 sm:flex-col sm:overflow-visible sm:pb-0"
    >
      {sections.map((id) => (
        <button
          key={id}
          id={`settings-tab-${id}`}
          type="button"
          role="tab"
          aria-selected={id === current}
          aria-controls={`settings-${id}`}
          tabIndex={id === current ? 0 : -1}
          onClick={() => onChoose(id)}
          onKeyDown={move}
          className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-left text-sm font-medium ${
            id === current ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          {labels[id]}
        </button>
      ))}
    </div>
  );
}
