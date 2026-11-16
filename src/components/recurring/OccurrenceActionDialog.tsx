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
        title="Delete this occurrence"
        message={`Skip "${occurrence.description}" on ${formatFullDate(occurrence.date)}? Other occurrences are unaffected.`}
        confirmLabel="Delete occurrence"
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
        title="Delete entire series"
        message={`Delete the recurring series "${occurrence.description}" and all of its projected occurrences? This cannot be undone.`}
        confirmLabel="Delete series"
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
        {formatFullDate(occurrence.date)} is part of a recurring series. What would you like to change?
      </p>
      <div className="flex flex-col gap-2">
        <button type="button" className={optionClass} onClick={onEditOccurrence}>
          Edit this occurrence only
        </button>
        <button type="button" className={optionClass} onClick={onEditSeries}>
          Edit entire series
        </button>
        <button
          type="button"
          className={`${optionClass} !text-rose-600 hover:!border-rose-300 hover:!bg-rose-50`}
          onClick={() => setConfirming('occurrence')}
        >
          Delete this occurrence only
        </button>
        <button
          type="button"
          className={`${optionClass} !text-rose-600 hover:!border-rose-300 hover:!bg-rose-50`}
          onClick={() => setConfirming('series')}
        >
          Delete entire series
        </button>
      </div>
    </Modal>
  );
}
