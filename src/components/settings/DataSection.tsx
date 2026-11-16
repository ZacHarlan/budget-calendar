import { useState } from 'react';
import { useBackups } from '../../hooks/useBackups';
import { PrimaryButton, SecondaryButton } from '../ui/formControls';

/**
 * Settings › Your data: back up everything to one file, restore from one,
 * and the automatic backups (daily, keeping 7, and before each update).
 * A backup is only the database — never the keys or passwords.
 */

const KIND_NAMES = { daily: 'Daily backup', 'before-update': 'Before an update', 'before-restore': 'Before a restore' } as const;

const size = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

export function DataSection() {
  const { status, downloadUrl, error, busy, restored, restore } = useBackups();
  const [chosen, setChosen] = useState<File | null>(null);

  return (
    <div className="flex flex-col gap-2 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
      {!status ? (
        <p className="text-slate-500">Checking…</p>
      ) : !status.supported ? (
        <p>{status.reason}</p>
      ) : (
        <>
          <p>Everything — accounts, history, settings, receipts and chats — in one file. Keys and passwords are never in it.</p>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={downloadUrl}
              download
              className="rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-indigo-700"
            >
              Back up now
            </a>
            <label className="cursor-pointer rounded-lg border border-slate-300 px-4 py-1.5 text-sm font-medium text-slate-700 hover:bg-white">
              Restore from a backup…
              <input
                type="file"
                aria-label="Backup file"
                accept=".gz,.tar.gz,application/gzip"
                className="sr-only"
                onChange={(event) => {
                  setChosen(event.target.files?.[0] ?? null);
                  event.target.value = '';
                }}
              />
            </label>
          </div>
          {chosen && !restored && (
            <div role="alertdialog" aria-label="Restore this backup?" className="flex flex-col gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3">
              <p>
                Replace everything in Budget Calendar with <strong>{chosen.name}</strong>? What&apos;s here now is saved as a backup first, so this can be
                undone by restoring that one.
              </p>
              <div className="flex gap-2">
                <PrimaryButton disabled={busy} onClick={() => void restore(chosen)}>
                  {busy ? 'Restoring…' : 'Restore'}
                </PrimaryButton>
                <SecondaryButton disabled={busy} onClick={() => setChosen(null)}>
                  Cancel
                </SecondaryButton>
              </div>
            </div>
          )}
          {restored && (
            <p role="status" className="text-emerald-700">
              Restored. Reloading…
            </p>
          )}
          <p className="text-xs text-slate-500">
            Automatic backups: every day (the last 7 are kept) and before each update, in {status.backupsDir}.
          </p>
          {status.automatic.length > 0 && (
            <ul aria-label="Automatic backups" className="text-xs text-slate-600">
              {status.automatic.slice(0, 3).map((backup) => (
                <li key={backup.name}>
                  {KIND_NAMES[backup.kind]} — {new Date(backup.createdAt).toLocaleString()} ({size(backup.bytes)})
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="text-rose-600">
          {error}
        </p>
      )}
    </div>
  );
}
