import { useState } from 'react';
import type { Occurrence } from '../../types';
import { useMutations } from '../../hooks/useMutations';
import { formatFullDate } from '../../services/dateUtils';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { Modal } from '../ui/Modal';

interface OccurrenceActionDialogProps {
  occurrence: Occurrence;
  onEditOccurrence: () => void;
  onEditSeries: () => void;
  onClose: () => void;
}

/**
 * Shown when a projected recurring occurrence is clicked. Edits/deletes
 * always ask "this occurrence only" vs "entire series" — occurrence-level
 * changes become stored exceptions; history is never mutated silently.
 */
export function OccurrenceActionDialog({
  occurrence,
  onEditOccurrence,
  onEditSeries,
  onClose,
}: OccurrenceActionDialogProps) {
  const mutations = useMutations();
  const [confirming, setConfirming] = useState<'occurrence' | 'series' | null>(null);

  if (confirming === 'occurrence') {
    return (
      <ConfirmDialog
        title="Skip only this one"
        message={`Skip "${occurrence.description}" on ${formatFullDate(occurrence.date)}? The other dates stay as they are.`}
        confirmLabel="Skip it"
        onCancel={() => setConfirming(null)}
        onConfirm={async () => {
          await mutations.skipOccurrence(occurrence);
          onClose();
        }}
      />
    );
  }
  if (confirming === 'series') {
    return (
      <ConfirmDialog
        title="Delete all of them"
        message={`Delete "${occurrence.description}" and every date it repeats on? This can’t be undone.`}
        confirmLabel="Delete all"
        onCancel={() => setConfirming(null)}
        onConfirm={async () => {
          await mutations.removeRule(occurrence.ruleId);
          onClose();
        }}
      />
    );
  }

  const optionClass =
    'w-full rounded-lg border border-slate-200 px-3 py-2 text-left text-sm font-medium text-slate-700 hover:border-indigo-300 hover:bg-indigo-50';

  return (
    <Modal title="Recurring transaction" onClose={onClose}>
      <p className="mb-3 text-sm text-slate-600">
        <span className="font-medium text-slate-800">{occurrence.description}</span> on{' '}
        {formatFullDate(occurrence.date)} repeats. Change only this one, or all of them?
      </p>
      <div className="flex flex-col gap-2">
        <button type="button" className={optionClass} onClick={onEditOccurrence}>
          Edit only this one
        </button>
        <button type="button" className={optionClass} onClick={onEditSeries}>
          Edit all of them
        </button>
        <button
          type="button"
          className={`${optionClass} !text-rose-600 hover:!border-rose-300 hover:!bg-rose-50`}
          onClick={() => setConfirming('occurrence')}
        >
          Skip only this one
        </button>
        <button
          type="button"
          className={`${optionClass} !text-rose-600 hover:!border-rose-300 hover:!bg-rose-50`}
          onClick={() => setConfirming('series')}
        >
          Delete all of them
        </button>
      </div>
    </Modal>
  );
}
