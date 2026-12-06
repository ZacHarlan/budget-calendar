import { useState } from 'react';
import type { Account } from '../../types';
import { useAiConnection } from '../../hooks/useAiConnection';
import { useEmailAlerts } from '../../hooks/useEmailAlerts';
import { OfxImport } from '../accounts/OfxImport';
import { AiConnectionSection } from '../settings/AiSettings';
import { BankSettings } from '../settings/BankSettings';
import { GmailSetup } from '../settings/GmailSetup';
import { PrimaryButton, SecondaryButton } from '../ui/formControls';

/**
 * The first-run welcome, in three steps — every one skippable, and
 * "Skip setup" ends it at once:
 *
 *  1. Your accounts: connect the bank (SimpleFIN, about $15 a year), import
 *     a bank file (free), or look around the demo first.
 *  2. AI (optional): the same connection form as Settings › AI.
 *  3. Email alerts (optional): the same Gmail form as Settings › Email alerts.
 *
 * Everything here is also in Settings, so nothing is lost by skipping.
 */

type Step = 'accounts' | 'ai' | 'email';
const STEPS: { id: Step; name: string }[] = [
  { id: 'accounts', name: 'Your accounts' },
  { id: 'ai', name: 'AI (optional)' },
  { id: 'email', name: 'Email alerts (optional)' },
];

export function Welcome({
  accounts,
  onTryDemo,
  onChooseBankAccounts,
  onFinish,
  error,
}: {
  accounts: Account[];
  onTryDemo: () => void;
  /** Opens Sync bank, to pick the bank's accounts. */
  onChooseBankAccounts: () => void;
  onFinish: (options?: { alertsOn?: boolean }) => Promise<void>;
  error: string | null;
}) {
  const [step, setStep] = useState<Step>('accounts');
  const [busy, setBusy] = useState(false);
  const at = STEPS.findIndex((candidate) => candidate.id === step);
  const finish = async (options?: { alertsOn?: boolean }) => {
    setBusy(true);
    try {
      await onFinish(options);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main aria-labelledby="welcome-title" className="mx-auto flex max-w-2xl flex-col gap-4 py-6">
      <header className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-indigo-700">Budget Calendar</p>
          <h1 id="welcome-title" className="text-2xl font-semibold text-slate-900">
            Welcome
          </h1>
        </div>
        <SecondaryButton disabled={busy} onClick={() => void finish()}>
          Skip setup
        </SecondaryButton>
      </header>
      <p className="text-sm text-slate-700">
        Your money on a calendar: what&apos;s in your accounts, what&apos;s coming in and going out, and what&apos;s left. Everything stays on this
        computer. Three quick steps — skip any of them; they&apos;re all in Settings later.
      </p>
      <ol aria-label="Setup steps" className="flex flex-wrap gap-2 text-xs">
        {STEPS.map((candidate, index) => (
          <li
            key={candidate.id}
            aria-current={candidate.id === step ? 'step' : undefined}
            className={`rounded-full px-2.5 py-1 font-medium ${candidate.id === step ? 'bg-indigo-600 text-white' : index < at ? 'bg-indigo-100 text-indigo-800' : 'bg-slate-100 text-slate-500'}`}
          >
            {index + 1}. {candidate.name}
          </li>
        ))}
      </ol>

      <section aria-label={STEPS[at]!.name} className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        {step === 'accounts' && <AccountsStep accounts={accounts} onTryDemo={onTryDemo} onChooseBankAccounts={onChooseBankAccounts} onNext={() => setStep('ai')} />}
        {step === 'ai' && <AiStep onBack={() => setStep('accounts')} onNext={() => setStep('email')} />}
        {step === 'email' && <EmailStep busy={busy} onBack={() => setStep('ai')} onFinish={finish} />}
      </section>
      {error && (
        <p role="alert" className="text-sm text-rose-600">
          {error}
        </p>
      )}
    </main>
  );
}

function StepButtons({ onBack, next, nextLabel, onNext, busy }: { onBack?: () => void; next: boolean; nextLabel?: string; onNext: () => void; busy?: boolean }) {
  return (
    <div className="flex justify-between gap-2 border-t border-slate-100 pt-3">
      {onBack ? <SecondaryButton onClick={onBack}>Back</SecondaryButton> : <span />}
      {next ? (
        <PrimaryButton disabled={busy} onClick={onNext}>
          {nextLabel ?? 'Next'}
        </PrimaryButton>
      ) : (
        <SecondaryButton disabled={busy} onClick={onNext}>
          Skip this step
        </SecondaryButton>
      )}
    </div>
  );
}

const CHOICE = 'flex flex-col items-start gap-1 rounded-lg border border-slate-200 p-3 text-left hover:border-indigo-300 hover:bg-indigo-50';

function AccountsStep({
  accounts,
  onTryDemo,
  onChooseBankAccounts,
  onNext,
}: {
  accounts: Account[];
  onTryDemo: () => void;
  onChooseBankAccounts: () => void;
  onNext: () => void;
}) {
  const [way, setWay] = useState<'bank' | 'file' | null>(null);
  return (
    <>
      <h2 className="text-lg font-semibold text-slate-900">Bring in your accounts</h2>
      {accounts.length > 0 && (
        <p role="status" className="text-sm text-emerald-700">
          {accounts.length === 1 ? '1 account' : `${accounts.length} accounts`} added: {accounts.map((account) => account.name).join(', ')}.
        </p>
      )}
      {way === null && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <button type="button" className={CHOICE} onClick={() => setWay('bank')}>
            <span className="font-semibold text-slate-900">Connect your bank</span>
            <span className="text-xs text-slate-600">
              Through SimpleFIN Bridge — about $15 a year, paid to them. New transactions come in by themselves.
            </span>
          </button>
          <button type="button" className={CHOICE} onClick={() => setWay('file')}>
            <span className="font-semibold text-slate-900">Import a bank file</span>
            <span className="text-xs text-slate-600">Free. Download an OFX file (QFX or QBO work too) from your bank&apos;s website.</span>
          </button>
          <button type="button" className={CHOICE} onClick={onTryDemo}>
            <span className="font-semibold text-slate-900">Try the demo</span>
            <span className="text-xs text-slate-600">Look around a made-up household first. Come back here any time.</span>
          </button>
        </div>
      )}
      {way === 'bank' && <BankSettings onChooseAccounts={onChooseBankAccounts} />}
      {way === 'file' && <OfxImport accounts={accounts} firstRun onDone={onNext} onCancel={() => setWay(null)} />}
      {way !== null && (
        <button type="button" className="self-start text-sm text-indigo-700 underline" onClick={() => setWay(null)}>
          Another way
        </button>
      )}
      <StepButtons next={accounts.length > 0} onNext={onNext} />
    </>
  );
}

function AiStep({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  const connection = useAiConnection();
  return (
    <>
      <h2 className="text-lg font-semibold text-slate-900">AI (optional)</h2>
      <p className="text-sm text-slate-700">
        An AI service writes the summaries in Reports, answers questions in Chat, reads receipt pictures, and sorts new transactions into categories.
        It&apos;s pay as you go: the service bills its own account for what&apos;s used. Everything else in the app works without it.
      </p>
      <AiConnectionSection connection={connection} />
      <StepButtons onBack={onBack} next={connection.status?.configured === true} onNext={onNext} />
    </>
  );
}

function EmailStep({ busy, onBack, onFinish }: { busy: boolean; onBack: () => void; onFinish: (options?: { alertsOn?: boolean }) => Promise<void> }) {
  const { status, error, busy: saving, recheck, saveAppPassword } = useEmailAlerts();
  const [alertsOn, setAlertsOn] = useState(true);
  const gmail = status?.gmail;
  const ready = gmail?.configured === true && gmail.connected;
  return (
    <>
      <h2 className="text-lg font-semibold text-slate-900">Email alerts (optional)</h2>
      <p className="text-sm text-slate-700">
        Emails from your own Gmail: a low balance coming up, bills due tomorrow, a bill or paycheck that didn&apos;t show up, and a Monday summary.
        Free — it needs a Gmail account with 2-Step Verification on.
      </p>
      {!status ? (
        <p className="text-sm text-slate-500">Checking Gmail…</p>
      ) : !gmail?.configured ? (
        <GmailSetup busy={saving} saveAppPassword={saveAppPassword} recheck={recheck} />
      ) : !gmail.connected ? (
        <p className="text-sm text-slate-700">Gmail is set up but not signed in yet — finish it in Settings › Email alerts.</p>
      ) : (
        <>
          <p role="status" className="text-sm text-emerald-700">
            Gmail is ready: alerts come from <strong>{gmail.address ?? 'your Gmail'}</strong>.
          </p>
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" className="mt-0.5" checked={alertsOn} onChange={(e) => setAlertsOn(e.target.checked)} />
            <span>
              Email me when something needs attention
              <span className="block text-xs text-slate-500">At most one email a day. Choose what&apos;s sent, and when, in Settings › Email alerts.</span>
            </span>
          </label>
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-rose-600">
          {error}
        </p>
      )}
      <StepButtons onBack={onBack} next nextLabel="Finish" busy={busy} onNext={() => void onFinish({ alertsOn: ready && alertsOn })} />
    </>
  );
}
