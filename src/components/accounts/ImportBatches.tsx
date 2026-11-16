import { useState } from 'react';
import { useImportBatches } from '../../hooks/useImportBatches';
import { formatShortDate } from '../../services/dateUtils';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { useMoney } from '../ui/useMoney';
import { PrimaryButton, SecondaryButton } from '../ui/formControls';

/**
 * The history imports still in the data — one per file and account — to undo
 * a mistake: tick one or several and remove them with all their transactions.
 * (A single transaction is deleted from the calendar, like any other.)
 */
export function ImportBatches({ onDone }: { onDone: () => void }) {
  const money = useMoney();
  const { batches, error, busy, remove } = useImportBatches();
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [confirming, setConfirming] = useState<number[] | null>(null);
  const [removed, setRemoved] = useState<number | null>(null);
  const toggle = (id: number) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  if (confirming) {
    const rows = (batches ?? []).filter((batch) => confirming.includes(batch.id)).reduce((sum, batch) => sum + batch.count, 0);
    return (
      <ConfirmDialog
        title="Remove imported transactions"
        message={`Remove ${confirming.length === 1 ? 'this import' : `these ${confirming.length} imports`} and all ${rows} of ${rows === 1 ? 'its transaction' : 'their transactions'}? Transactions from the bank sync are not touched. You can import the file again later.`}
        confirmLabel="Remove"
        onCancel={() => setConfirming(null)}
        onConfirm={async () => {
          const count = await remove(confirming);
          if (count !== null) {
            setRemoved(count);
            setSelected(new Set());
          }
          setConfirming(null);
        }}
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-slate-600">
        Each import of a file into an account. Remove one — or tick several — to take out all its transactions. To delete a single transaction, click
        it on the calendar.
      </p>
      {removed !== null && (
        <p role="status" className="text-sm text-emerald-700">
          Removed {removed} {removed === 1 ? 'transaction' : 'transactions'}.
        </p>
      )}
      {batches === null ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : batches.length === 0 ? (
        <p className="py-4 text-center text-sm text-slate-500">No imported history.</p>
      ) : (
        <ul aria-label="Imports" className="flex max-h-96 flex-col gap-2 overflow-y-auto">
          {batches.map((batch) => (
            <li key={batch.id} className="flex items-center gap-3 rounded-lg border border-slate-200 px-3 py-2 text-sm">
              <input type="checkbox" aria-label={`Select ${batch.fileName ?? 'import'} into ${batch.accountName}`} checked={selected.has(batch.id)} onChange={() => toggle(batch.id)} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-slate-900">{batch.accountName}</p>
                <p className="text-xs text-slate-500">
                  {batch.count} {batch.count === 1 ? 'transaction' : 'transactions'}, {formatShortDate(batch.firstDate)} – {formatShortDate(batch.lastDate)} · net{' '}
                  {money.cents(batch.netCents)} · {batch.fileName ? `${batch.fileName}, ` : ''}imported {new Date(batch.createdAt).toLocaleString()}
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirming([batch.id])}
                className="rounded px-2 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p role="alert" className="text-sm text-rose-600">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <SecondaryButton onClick={onDone}>Back</SecondaryButton>
        <PrimaryButton onClick={() => setConfirming([...selected])} disabled={busy || selected.size === 0}>
          Remove selected{selected.size > 0 ? ` (${selected.size})` : ''}
        </PrimaryButton>
      </div>
    </div>
  );
}
