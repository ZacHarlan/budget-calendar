import type { CalendarEntry, DayData, ISODate } from '../../types';
import { formatFullDate } from '../../services/dateUtils';
import { useMoney } from '../ui/useMoney';
import { Modal } from '../ui/Modal';
import { PrimaryButton } from '../ui/formControls';
import { BalanceBadge } from './BalanceBadge';
import { EntryChip } from './EntryChip';
import { dayWarning } from './dayWarning';

interface DayDetailPanelProps {
  day: DayData;
  today: ISODate;
  /** The low-balance threshold, or null when the balance in view is not cash (a card, a loan, net worth): no warnings then. */
  thresholdCents: number | null;
  onClose: () => void;
  onAddTransaction: () => void;
  onEntryClick: (entry: CalendarEntry) => void;
}

/** Full list of a day's entries with net and running balance. */
export function DayDetailPanel({ day, today, thresholdCents, onClose, onAddTransaction, onEntryClick }: DayDetailPanelProps) {
  const money = useMoney();
  const { danger, thresholdCents: judgedAgainst } = dayWarning(day, today, thresholdCents);
  return (
    <Modal title={formatFullDate(day.date)} onClose={onClose}>
      <div className="mb-3 flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-sm">
        <span className="text-slate-600">
          Day net{' '}
          <span className={`font-semibold tabular-nums ${day.netCents >= 0 ? 'text-emerald-700' : 'text-rose-600'}`}>
            {money.cents(day.netCents)}
          </span>
        </span>
        <span className="text-slate-600">
          End balance <BalanceBadge balanceCents={day.endBalanceCents} thresholdCents={judgedAgainst} />
        </span>
      </div>

      {day.entries.length === 0 ? (
        <p className="py-6 text-center text-sm text-slate-400">No transactions on this day.</p>
      ) : (
        <ul className="flex max-h-80 flex-col gap-1 overflow-y-auto">
          {day.entries.map((entry, i) => (
            <li key={entry.kind === 'transaction' ? `t${entry.transaction.id}` : `o${entry.occurrence.ruleId}-${i}`}>
              <EntryChip entry={entry} today={today} danger={danger} showContext onClick={() => onEntryClick(entry)} />
            </li>
          ))}
        </ul>
      )}

      <div className="mt-4 flex justify-end">
        <PrimaryButton onClick={onAddTransaction}>Add transaction</PrimaryButton>
      </div>
    </Modal>
  );
}
