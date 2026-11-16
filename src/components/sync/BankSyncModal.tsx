import { useEffect, useState } from 'react';
import type {
  Account,
  SimplefinLinkChoice,
  SimplefinPreview,
  SimplefinStatus,
  SimplefinSyncResult,
} from '../../types';
import { useSimplefinSync } from '../../hooks/useSimplefinSync';
import { addDaysISO, todayISO } from '../../services/dateUtils';
import { Modal } from '../ui/Modal';
import { Field, PrimaryButton, SecondaryButton, SelectInput } from '../ui/formControls';
import { CalNote } from '../cal/CalNote';

interface BankSyncModalProps {
  accounts: Account[];
  onClose: () => void;
}

type Step =
  | { name: 'start' }
  | { name: 'choose'; preview: SimplefinPreview; choices: Record<string, SimplefinLinkChoice> }
  | { name: 'done'; result: SimplefinSyncResult };

/**
 * SimpleFIN Bridge recommends ≤45 days per request (it warns beyond that)
 * and hard-caps at 90; stay a day inside the cap.
 */
const HISTORY_OPTIONS = [
  { label: 'Last 14 days', days: 14 },
  { label: 'Last 45 days (recommended max)', days: 45 },
  { label: 'Last 90 days (first-time backfill)', days: 89 },
];

const choiceValue = (choice: SimplefinLinkChoice): string =>
  choice.kind === 'link' ? `link:${choice.accountId}` : choice.kind;

function parseChoice(value: string): SimplefinLinkChoice {
  if (value.startsWith('link:')) return { kind: 'link', accountId: Number(value.slice(5)) };
  return value === 'skip' ? { kind: 'skip' } : { kind: 'create' };
}

/**
 * The sync is done; its new transactions are being categorized in the
 * background. Says so, then what came of it — closing the dialog is fine,
 * the categories show up on their own when it finishes.
 */
function CategorizingNote({ wait }: { wait: () => Promise<SimplefinStatus> }) {
  const [outcome, setOutcome] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void wait().then((status) => {
      if (cancelled) return;
      const note = status.lastRun?.message?.split(' | ').find((part) => /categoriz/i.test(part));
      setOutcome(note ?? 'Done.');
    });
    return () => {
      cancelled = true;
    };
  }, [wait]);
  return (
    <p role="status" className="text-sm text-slate-600">
      {outcome ?? 'Categorizing the new transactions in the background — you can close this; the categories appear when it finishes.'}
    </p>
  );
}

/** Bank sync: fetch from SimpleFIN → map bank accounts to local ones → import. */
export function BankSyncModal({ accounts, onClose }: BankSyncModalProps) {
  const pipeline = useSimplefinSync();
  const [step, setStep] = useState<Step>({ name: 'start' });
  const [historyDays, setHistoryDays] = useState(45);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<SimplefinStatus | null>(null);

  // Local status only (last sync run) — this never contacts the bank.
  useEffect(() => {
    let cancelled = false;
    pipeline.status().then(
      (next) => !cancelled && setStatus(next),
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [pipeline]);

  const run = async (work: () => Promise<Step>) => {
    setBusy(true);
    setError(null);
    try {
      setStep(await work());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Bank sync failed.');
    } finally {
      setBusy(false);
    }
  };

  const fetchAccounts = () =>
    run(async () => {
      const preview = await pipeline.fetchPreview(addDaysISO(todayISO(), -historyDays));
      const choices = Object.fromEntries(preview.accounts.map((a) => [a.simplefinId, a.defaultChoice]));
      return { name: 'choose', preview, choices };
    });

  return (
    <Modal title="Sync bank (SimpleFIN)" onClose={onClose} wide={step.name === 'choose'}>
      <div className="flex flex-col gap-3">
        {step.name === 'start' && (
          <>
            <p className="text-sm text-slate-600">
              Pulls posted transactions and current balances from your bank through SimpleFIN. The connection
              (Settings › Bank) stays on this computer; already-synced transactions are skipped. Linked accounts also
              sync automatically in the background.
            </p>
            {status?.lastRun && (
              <p className="text-xs text-slate-500">
                Last {status.lastRun.trigger} sync: {new Date(status.lastRun.startedAt).toLocaleString()} —{' '}
                {status.lastRun.status === 'ok' ? `${status.lastRun.imported} imported` : status.lastRun.status}
              </p>
            )}
            <Field label="History to fetch">
              <SelectInput value={historyDays} onChange={(e) => setHistoryDays(Number(e.target.value))}>
                {HISTORY_OPTIONS.map((option) => (
                  <option key={option.days} value={option.days}>
                    {option.label}
                  </option>
                ))}
              </SelectInput>
            </Field>
            <p className="text-xs text-slate-500">SimpleFIN allows about 24 fetches per day.</p>
          </>
        )}

        {step.name === 'choose' && (
          <>
            {step.preview.accounts.length === 0 ? (
              <p className="text-sm text-slate-600">SimpleFIN returned no accounts for this connection.</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {step.preview.accounts.map((remote) => {
                  const { label } = remote;
                  const isNew = remote.defaultChoice.kind === 'create';
                  return (
                    // The name gets its own line: beside the picker (as wide as
                    // its longest option) it was squeezed down to a few letters.
                    <li key={remote.simplefinId} className="flex flex-col gap-1.5 rounded-lg border border-slate-200 px-3 py-2">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                        <p className="min-w-0 break-words text-sm font-medium text-slate-900">{label}</p>
                        <p className="text-xs text-slate-500">
                          {isNew && <span className="mr-1 rounded bg-emerald-50 px-1.5 py-0.5 font-medium text-emerald-700">New</span>}
                          {remote.transactionCount} transactions fetched
                        </p>
                      </div>
                      <SelectInput
                        aria-label={`Sync ${label} into`}
                        value={choiceValue(step.choices[remote.simplefinId] ?? { kind: 'skip' })}
                        onChange={(event) =>
                          setStep({
                            ...step,
                            choices: { ...step.choices, [remote.simplefinId]: parseChoice(event.target.value) },
                          })
                        }
                      >
                        <option value="create">Add as a new account</option>
                        {accounts.map((account) => (
                          <option key={account.id} value={`link:${account.id}`}>
                            Into: {account.name}
                          </option>
                        ))}
                        <option value="skip">Don't sync</option>
                      </SelectInput>
                    </li>
                  );
                })}
              </ul>
            )}
            {step.preview.warnings.length > 0 && (
              <ul className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                {step.preview.warnings.map((warning, i) => (
                  <li key={i}>{warning}</li>
                ))}
              </ul>
            )}
            <p className="text-xs text-slate-500">
              Synced accounts take the bank's reported balance as their starting balance. A bank row with the same amount as a
              transaction you typed in or imported, within three days, is treated as that transaction — never counted twice.
            </p>
          </>
        )}

        {step.name === 'done' && (
          <>
            {step.result.accounts.length === 0 && <p className="text-sm text-slate-600">Nothing was synced.</p>}
            <ul className="flex flex-col gap-1 text-sm text-slate-700">
              {step.result.accounts.map((account) => (
                <li key={account.simplefinId}>
                  <span className="font-medium text-slate-900">{account.accountName}</span>: {account.imported}{' '}
                  imported, {account.skippedDuplicates} duplicates skipped
                  {account.skippedPending > 0 ? `, ${account.skippedPending} pending ignored` : ''}
                </li>
              ))}
            </ul>
            {step.result.categorizing && <CategorizingNote wait={pipeline.waitForCategorizing} />}
            {step.result.warnings.length > 0 && (
              <ul className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                {step.result.warnings.map((warning, i) => (
                  <li key={i}>{warning}</li>
                ))}
              </ul>
            )}
          </>
        )}

        {busy && (
          <CalNote pose="thinking" role="status" className="text-sm text-slate-600">
            {step.name === 'choose' ? 'Syncing your accounts…' : 'Fetching from your bank…'}
          </CalNote>
        )}
        {error && (
          <CalNote pose="concerned" role="alert" className="text-sm text-rose-600">
            {error}
          </CalNote>
        )}

        <div className="mt-2 flex justify-end gap-2">
          <SecondaryButton onClick={onClose}>{step.name === 'done' ? 'Close' : 'Cancel'}</SecondaryButton>
          {step.name === 'start' && (
            <PrimaryButton onClick={() => void fetchAccounts()} disabled={busy}>
              {busy ? 'Fetching…' : 'Fetch from bank'}
            </PrimaryButton>
          )}
          {step.name === 'choose' && (
            <PrimaryButton
              onClick={() =>
                void run(async () => ({ name: 'done', result: await pipeline.sync(step.choices) }))
              }
              disabled={busy || step.preview.accounts.length === 0}
            >
              {busy ? 'Syncing…' : 'Sync'}
            </PrimaryButton>
          )}
        </div>
      </div>
    </Modal>
  );
}
