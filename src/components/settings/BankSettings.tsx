import { type KeyboardEvent, useState } from 'react';
import { useBankConnection } from '../../hooks/useBankConnection';
import { lastSyncText } from '../sync/syncRunText';
import { Field, PrimaryButton, SecondaryButton, SelectInput, TextInput } from '../ui/formControls';

/**
 * Settings › Bank: the SimpleFIN connection and how often linked accounts
 * sync on their own. Connecting saves on its own (the server claims the
 * token at once and keeps only what it gets back); the interval is saved
 * with the Settings form. The first-run welcome shows the connection only,
 * with a button on to choosing the accounts.
 */

const BRIDGE_URL = 'https://beta-bridge.simplefin.org/';

/** '' = the default (every 12 hours, unless .env says otherwise). */
const INTERVALS: { value: string; label: string }[] = [
  { value: '', label: 'Every 12 hours (default)' },
  { value: '6', label: 'Every 6 hours' },
  { value: '24', label: 'Once a day' },
  { value: '0', label: 'Off — only when I click Sync bank' },
];

export function BankSettings({
  autoSyncHours,
  onAutoSyncChange,
  onChooseAccounts,
}: {
  autoSyncHours?: number;
  /** Without it, the interval isn't offered. */
  onAutoSyncChange?: (hours: number | undefined) => void;
  /** Once connected, a button on to Sync bank's account picker (the welcome). */
  onChooseAccounts?: () => void;
}) {
  const { status, error, busy, connect, disconnect } = useBankConnection();
  const [token, setToken] = useState('');
  const [justConnected, setJustConnected] = useState(false);

  const submit = async () => {
    if (!token.trim() || busy) return;
    setJustConnected(false);
    if (await connect(token.trim())) {
      setToken('');
      setJustConnected(true);
    }
  };
  /** Enter connects; it must not submit (and close) the whole Settings form. */
  const onEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    void submit();
  };
  const lastRun = status?.lastRun;

  return (
    <fieldset className="flex flex-col gap-2 rounded-lg bg-slate-50 p-3">
      <legend className="sr-only">Bank</legend>
      <p className="text-sm text-slate-700">
        <span className="font-medium text-slate-800">Bank: </span>
        {!status ? 'checking…' : status.connected ? 'connected through SimpleFIN.' : 'not connected.'}
        {lastRun && (
          <span className="block text-xs text-slate-500">{lastSyncText(lastRun)}</span>
        )}
      </p>

      {status && !status.connected && (
        <>
          <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-700">
            <li>
              Open{' '}
              <a href={BRIDGE_URL} target="_blank" rel="noreferrer" className="font-medium text-indigo-700 underline">
                SimpleFIN Bridge
              </a>{' '}
              (about $15 a year, paid to them), connect your bank there, and create a setup token.
            </li>
            <li>Paste the token here. It works once: connecting uses it up and keeps only the connection.</li>
          </ol>
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-0 flex-1">
              <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">Setup token</span>
              <TextInput type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} onKeyDown={onEnter} placeholder="aHR0cHM6Ly9…" />
            </label>
            <PrimaryButton disabled={busy || !token.trim()} onClick={() => void submit()}>
              {busy ? 'Connecting…' : 'Connect'}
            </PrimaryButton>
          </div>
        </>
      )}

      {status?.connected && (
        <div className="flex flex-wrap items-center gap-2">
          <SecondaryButton disabled={busy} onClick={() => void disconnect()}>
            Disconnect
          </SecondaryButton>
          <span className="text-xs text-slate-500">
            Forgets the connection here. To end it at SimpleFIN too, remove it in SimpleFIN Bridge. Your accounts and history stay.
          </span>
        </div>
      )}
      {status?.connected && (
        <p className="text-xs text-slate-500">
          When your bank says a connection needs attention, sign in to{' '}
          <a href={BRIDGE_URL} target="_blank" rel="noreferrer" className="font-medium text-indigo-700 underline">
            SimpleFIN Bridge
          </a>{' '}
          and reconnect that bank there.
        </p>
      )}

      {onChooseAccounts && status?.connected && (
        <div className="flex flex-wrap items-center gap-2">
          <PrimaryButton onClick={onChooseAccounts}>Choose accounts</PrimaryButton>
          <span className="text-sm text-slate-600">Pick which of your bank&apos;s accounts to bring in.</span>
        </div>
      )}
      {justConnected && status?.connected && !onChooseAccounts && (
        <p role="status" className="text-sm text-emerald-700">
          Connected. Click <strong>Sync bank</strong> to choose which accounts to bring in.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-rose-600">
          {error}
        </p>
      )}

      {onAutoSyncChange && (
        <>
          <Field label="Sync linked accounts automatically">
            <SelectInput value={autoSyncHours === undefined ? '' : String(autoSyncHours)} onChange={(e) => onAutoSyncChange(e.target.value === '' ? undefined : Number(e.target.value))}>
              {INTERVALS.map((interval) => (
                <option key={interval.value} value={interval.value}>
                  {interval.label}
                </option>
              ))}
            </SelectInput>
          </Field>
          <p className="text-xs text-slate-500">
            Brings in new transactions while the app is running. SimpleFIN allows about 24 requests a day; this uses a few. New accounts are only added
            when you click Sync bank.
          </p>
        </>
      )}
    </fieldset>
  );
}
