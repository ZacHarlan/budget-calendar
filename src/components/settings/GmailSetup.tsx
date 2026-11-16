import { useId, useState } from 'react';
import { PrimaryButton, SecondaryButton, TextInput } from '../ui/formControls';

/**
 * Connecting Gmail with an app password, in two steps — in Settings › Email
 * alerts and in the first-run welcome. The password goes to the server and
 * is never shown again.
 */
export function GmailSetup({
  busy,
  saveAppPassword,
  recheck,
}: {
  busy: boolean;
  saveAppPassword: (address: string, appPassword: string) => Promise<boolean>;
  recheck: () => Promise<void>;
}) {
  const [gmailAddress, setGmailAddress] = useState('');
  const [appPassword, setAppPassword] = useState('');
  const passwordId = useId();
  const saveGmail = async () => {
    if (await saveAppPassword(gmailAddress.trim(), appPassword)) setAppPassword('');
  };
  return (
    <div className="flex flex-col gap-2 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
      <p className="font-medium text-slate-800">Set up in two steps (about a minute):</p>
      <ol className="list-decimal space-y-1.5 pl-5">
        <li>
          Open{' '}
          <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer" className="font-medium text-indigo-700 underline">
            Google app passwords
          </a>
          , name it "Budget Calendar", and copy the 16-letter password it shows. It's not your Google password, and you can delete it there any
          time. (Google only offers this with 2-Step Verification on.)
        </li>
        <li>Enter your Gmail address and that password here:</li>
      </ol>
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1">
          <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">Gmail address</span>
          <TextInput
            type="email"
            autoComplete="off"
            value={gmailAddress}
            onChange={(e) => setGmailAddress(e.target.value)}
            onKeyDown={(e) => {
              // Enter goes on to the password; it must not submit (and close) the whole Settings form.
              if (e.key === 'Enter') {
                e.preventDefault();
                document.getElementById(passwordId)?.focus();
              }
            }}
            placeholder="you@gmail.com"
          />
        </label>
        <label className="min-w-0 flex-1">
          <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">App password</span>
          <TextInput
            id={passwordId}
            type="password"
            autoComplete="off"
            value={appPassword}
            onChange={(e) => setAppPassword(e.target.value)}
            onKeyDown={(e) => {
              // Enter saves the email connection, not the whole Settings form.
              if (e.key === 'Enter') {
                e.preventDefault();
                void saveGmail();
              }
            }}
            placeholder="abcd efgh ijkl mnop"
          />
        </label>
        <PrimaryButton disabled={busy || !gmailAddress.trim() || !appPassword.trim()} onClick={() => void saveGmail()}>
          Use this Gmail
        </PrimaryButton>
      </div>
      <div className="flex items-center gap-3">
        <SecondaryButton onClick={() => void recheck()}>Check again</SecondaryButton>
        <span className="text-xs text-slate-500">The password stays on this computer and is never shown again.</span>
      </div>
    </div>
  );
}
