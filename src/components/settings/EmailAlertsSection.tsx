import { useState } from 'react';
import type { AlertSettings, UnsavedAlertSettings } from '../../types';
import { useDesktop } from '../../hooks/useDesktop';
import { useAlertFormRules, useEmailAlerts } from '../../hooks/useEmailAlerts';
import { Field, PrimaryButton, SecondaryButton, SelectInput, TextInput } from '../ui/formControls';
import { GmailSetup } from './GmailSetup';

const hourLabel = (hour: number) => `${hour % 12 === 0 ? 12 : hour % 12}:00 ${hour < 12 ? 'AM' : 'PM'}`;

/**
 * Settings › Email alerts: Gmail (an app password typed here, or Google
 * sign-in), what is sent, when, and to whom. In the desktop app, also the
 * switch for notifications on the computer, which need no email: the kinds,
 * the hour and the watched accounts apply to both.
 */
export function EmailAlertsSection({
  alerts,
  onChange,
  recipients,
  draft,
  onDraftChange,
  onAdd,
  onRemove,
  dirty,
  persist,
  unsaved,
}: {
  alerts: AlertSettings;
  onChange: (next: AlertSettings) => void;
  /** Who gets the alerts; empty means the Gmail address that sends them. */
  recipients: string[];
  /** The Add box's text. */
  draft: string;
  onDraftChange: (text: string) => void;
  onAdd: () => void;
  onRemove: (address: string) => void;
  dirty: boolean;
  persist: () => Promise<boolean>;
  unsaved: () => UnsavedAlertSettings | null;
}) {
  const { status, error, busy, watchableAccounts, connect, disconnect, recheck, sendTest, saveAppPassword } = useEmailAlerts();
  const { maxRecipients } = useAlertFormRules();
  const [testResult, setTestResult] = useState<string | null>(null);
  const gmail = status?.gmail;
  // The desktop app can also say it on the computer — no email needed for that.
  const notifies = useDesktop().info?.notifications === true;
  const notifying = notifies && alerts.notifications !== false;
  /** What to watch for, and from when, matters as soon as either way of telling is on. */
  const active = alerts.enabled || notifying;
  const set = (patch: Partial<AlertSettings>) => onChange({ ...alerts, ...patch });
  const watched = new Set(alerts.accountIds ?? []);
  const toggleAccount = (id: number) => {
    const next = new Set(watched);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    set({ accountIds: next.size ? [...next] : undefined });
  };

  // A test uses what is on screen and saves nothing, so Cancel still means cancel.
  const test = async () => {
    setTestResult(null);
    const values = unsaved();
    if (!values) return;
    const outcome = await sendTest(values);
    if (outcome?.ran) setTestResult(outcome.status === 'sent' ? 'Test email sent — check your inbox.' : (outcome.message ?? 'The test email failed.'));
  };

  // Connecting leaves the page: unsaved changes are saved first — and the button says so.
  const connectGmail = async () => {
    if (dirty && !(await persist())) return;
    await connect();
  };

  const kinds: { key: 'lowBalance' | 'billsDue' | 'overdue' | 'subscriptions' | 'weekly'; label: string }[] = [
    { key: 'lowBalance', label: 'An account heading below the threshold in the next two weeks' },
    { key: 'billsDue', label: 'Bills due tomorrow' },
    { key: 'overdue', label: 'An expected bill or paycheck that has not shown up' },
    { key: 'subscriptions', label: 'A subscription that got more expensive, or one you pay for twice' },
    { key: 'weekly', label: 'Monday summary (sent even when all is well)' },
  ];

  return (
    <fieldset className="mt-2 flex flex-col gap-3 border-t border-slate-200 pt-3">
      <legend className="sr-only">Email alerts</legend>
      <h3 className="text-sm font-semibold text-slate-800">Email alerts</h3>

      {!status ? (
        <p className="text-sm text-slate-500">Checking Gmail…</p>
      ) : !gmail?.configured ? (
        <GmailSetup busy={busy} saveAppPassword={saveAppPassword} recheck={recheck} />
      ) : !gmail.connected ? (
        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
          <span>Gmail is not connected.</span>
          <PrimaryButton disabled={busy} onClick={() => void connectGmail()}>
            {dirty ? 'Save & connect Gmail' : 'Connect Gmail'}
          </PrimaryButton>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
          <span>
            Sending from <strong className="text-slate-800">{gmail.address ?? 'your Gmail'}</strong>
          </span>
          <SecondaryButton disabled={busy} onClick={() => void test()}>
            Send test email
          </SecondaryButton>
          <SecondaryButton disabled={busy} onClick={() => void disconnect()}>
            Disconnect
          </SecondaryButton>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-rose-600">
          {error}
        </p>
      )}
      {testResult && (
        <p role="status" className="text-sm text-slate-600">
          {testResult}
        </p>
      )}
      {status?.lastRun && (
        <p className="text-xs text-slate-500">
          Last {status.lastRun.trigger === 'test' ? 'test' : 'run'} {new Date(status.lastRun.createdAt).toLocaleString()}:{' '}
          {status.lastRun.status === 'sent'
            ? `sent (${status.lastRun.alertCount} alert${status.lastRun.alertCount === 1 ? '' : 's'})`
            : status.lastRun.status === 'nothing'
              ? 'nothing needed attention'
              : status.lastRun.status === 'sending'
                ? 'sending (or interrupted — not sent again that day)'
                : `failed — ${status.lastRun.message ?? 'unknown error'}`}
        </p>
      )}

      {notifies && (
        <label className="flex items-start gap-2 text-sm text-slate-700">
          <input type="checkbox" className="mt-0.5" checked={notifying} onChange={(e) => set({ notifications: e.target.checked })} />
          <span>
            Show a notification on this computer when something needs attention
            <span className="block text-xs text-slate-500">
              At most one a day, while Budget Calendar is running. No email setup needed; the Monday summary is email only.
            </span>
          </span>
        </label>
      )}

      <label className="flex items-start gap-2 text-sm text-slate-700">
        <input type="checkbox" className="mt-0.5" checked={alerts.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        <span>
          Email me when something needs attention
          <span className="block text-xs text-slate-500">
            At most one email a day. A low balance may be mentioned again after a week; anything else is said once.
          </span>
        </span>
      </label>

      <div className={`flex flex-col gap-2 pl-6 ${active ? '' : 'opacity-60'}`}>
        {kinds.map(({ key, label }) => (
          <label key={key} className="flex items-start gap-2 text-sm text-slate-700">
            {/* The Monday summary is an email: it follows the email switch alone. */}
            <input type="checkbox" className="mt-0.5" disabled={key === 'weekly' ? !alerts.enabled : !active} checked={alerts[key] !== false} onChange={(e) => set({ [key]: e.target.checked })} />
            <span>{label}</span>
          </label>
        ))}
        <label className="ml-6 flex items-start gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            className="mt-0.5"
            disabled={!alerts.enabled || !alerts.weekly}
            checked={alerts.aiAssessment === true}
            onChange={(e) => set({ aiAssessment: e.target.checked })}
          />
          <span>
            With an AI check-in: how the week, the month and the year compare with the ones before
            <span className="block text-xs text-slate-500">
              The app works out every figure; the AI only reads the totals and says what they mean. One AI call a week.
            </span>
          </span>
        </label>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={notifies ? 'From this hour' : 'Send from'}>
            <SelectInput disabled={!active} value={alerts.sendHour} onChange={(e) => set({ sendHour: Number(e.target.value) })}>
              {Array.from({ length: 24 }, (_, hour) => (
                <option key={hour} value={hour}>
                  {hourLabel(hour)}
                </option>
              ))}
            </SelectInput>
          </Field>
        </div>
        <div>
          <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Send to</p>
          {recipients.length === 0 ? (
            <p className="mb-2 text-xs text-slate-500">Nobody added yet: alerts go to {gmail?.address ?? 'the connected Gmail'}.</p>
          ) : (
            <ul aria-label="Recipients" className="mb-2 flex flex-wrap gap-2">
              {recipients.map((address) => (
                <li key={address} className="flex items-center gap-1 rounded-full bg-slate-100 py-0.5 pl-3 pr-1 text-sm text-slate-800">
                  {address}
                  <button
                    type="button"
                    disabled={!alerts.enabled}
                    onClick={() => onRemove(address)}
                    aria-label={`Remove ${address}`}
                    className="rounded-full px-1.5 text-slate-500 hover:bg-slate-200 hover:text-slate-800"
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex gap-2">
            <TextInput
              aria-label="Add an email address"
              disabled={!alerts.enabled}
              placeholder="name@example.com"
              value={draft}
              onChange={(e) => onDraftChange(e.target.value)}
              onKeyDown={(e) => {
                // Enter adds the address; it must not submit (and close) the whole Settings form.
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onAdd();
                }
              }}
            />
            <SecondaryButton onClick={onAdd} disabled={!alerts.enabled || !draft.trim()}>
              Add
            </SecondaryButton>
          </div>
          <p className="mt-1 text-xs text-slate-500">Everyone gets the same email, up to {maxRecipients} people.</p>
        </div>
        {watchableAccounts.holdsMoney.length + watchableAccounts.owed.length > 1 && (
          <div className="flex flex-col gap-2">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Watch these accounts (all when none are ticked)</p>
            {[
              { title: 'Checking & savings', note: 'Low balance ahead, bills due and anything overdue.', accounts: watchableAccounts.holdsMoney },
              { title: 'Cards & loans', note: 'Bills due and anything overdue (what is owed is not a low balance).', accounts: watchableAccounts.owed },
            ]
              .filter((group) => group.accounts.length > 0)
              .map((group) => (
                <fieldset key={group.title}>
                  <legend className="text-sm font-medium text-slate-700">{group.title}</legend>
                  <p className="mb-1 text-xs text-slate-500">{group.note}</p>
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    {group.accounts.map(({ id, name }) => (
                      <label key={id} className="flex items-center gap-2 text-sm text-slate-700">
                        <input type="checkbox" disabled={!active} checked={id !== undefined && watched.has(id)} onChange={() => id !== undefined && toggleAccount(id)} />
                        {name}
                      </label>
                    ))}
                  </div>
                </fieldset>
              ))}
          </div>
        )}
      </div>
    </fieldset>
  );
}
