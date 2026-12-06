import type { CalendarEntry, DayData, ISODate } from '../../types';
import { formatDayLabel } from '../../services/dateUtils';
import { useMoney } from '../ui/useMoney';
import { BalanceBadge } from '../calendar/BalanceBadge';
import { EntryChip } from '../calendar/EntryChip';
import { dayWarning } from '../calendar/dayWarning';

interface AgendaViewProps {
  days: DayData[];
  today: ISODate;
  /** The low-balance threshold, or null when the balance in view is not cash (a card, a loan, net worth): no warnings then. */
  thresholdCents: number | null;
  onAddTransaction: (date: ISODate) => void;
  onEntryClick: (entry: CalendarEntry) => void;
}

/**
 * Narrow-viewport replacement for the month grid: a scrollable agenda of
 * the month's days with the same net / running-balance information.
 */
export function AgendaView({ days, today, thresholdCents, onAddTransaction, onEntryClick }: AgendaViewProps) {
  const money = useMoney();
  const monthDays = days.filter((day) => day.inMonth);

  return (
    <ul className="flex flex-col gap-2" aria-label="Month agenda">
      {monthDays.map((day) => {
        const { danger, thresholdCents: judgedAgainst } = dayWarning(day, today, thresholdCents);
        return (
        <li
          key={day.date}
          className={`rounded-xl border bg-white p-3 shadow-sm ${
            day.date === today ? 'border-indigo-400 ring-1 ring-indigo-200' : 'border-slate-200'
          }`}
        >
          <div className="mb-1 flex items-center justify-between">
            <span className={`text-sm font-semibold ${day.date === today ? 'text-indigo-700' : 'text-slate-700'}`}>
              {formatDayLabel(day.date)}
            </span>
            <button
              type="button"
              onClick={() => onAddTransaction(day.date)}
              aria-label={`Add transaction on ${day.date}`}
              className="rounded-lg px-2 py-0.5 text-sm font-medium text-indigo-600 hover:bg-indigo-50"
            >
              + Add
            </button>
          </div>

          {day.entries.length > 0 && (
            <div className="mb-2 flex flex-col gap-1">
              {day.entries.map((entry, i) => (
                <EntryChip
                  key={entry.kind === 'transaction' ? `t${entry.transaction.id}` : `o${entry.occurrence.ruleId}-${i}`}
                  entry={entry}
                  today={today}
                  danger={danger}
                  onClick={() => onEntryClick(entry)}
                  compact
                  showContext
                />
              ))}
            </div>
          )}

          <div className="flex items-center justify-between border-t border-slate-100 pt-1.5 text-xs">
            <span className={`tabular-nums ${day.netCents === 0 ? 'text-slate-500' : day.netCents > 0 ? 'text-emerald-700' : 'text-rose-600'}`}>
              Net {money.cents(day.netCents)}
            </span>
            <BalanceBadge balanceCents={day.endBalanceCents} thresholdCents={judgedAgainst} className="text-xs" />
          </div>
        </li>
        );
      })}
    </ul>
  );
}
