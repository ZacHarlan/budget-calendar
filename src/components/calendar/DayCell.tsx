import type { CalendarEntry, DayData, ISODate } from '../../types';
import { formatWeekdayMonth } from '../../services/dateUtils';
import { useMoney } from '../ui/useMoney';
import { BalanceBadge } from './BalanceBadge';
import { EntryChip } from './EntryChip';
import { dayWarning } from './dayWarning';

const MAX_VISIBLE_CHIPS = 4;

interface DayCellProps {
  day: DayData;
  today: ISODate;
  isFocused: boolean;
  /** The low-balance threshold, or null when the balance in view is not cash (a card, a loan, net worth): no warnings then. */
  thresholdCents: number | null;
  onSelect: () => void;
  onAddTransaction: () => void;
  onOpenDetail: () => void;
  onEntryClick: (entry: CalendarEntry) => void;
}

/**
 * One day in the month grid. Clicking empty space adds a transaction
 * (date pre-filled); clicking a chip edits it; "+N more" or Enter opens
 * the day-detail panel.
 */
export function DayCell({
  day,
  today,
  isFocused,
  thresholdCents,
  onSelect,
  onAddTransaction,
  onOpenDetail,
  onEntryClick,
}: DayCellProps) {
  const money = useMoney();
  const dayNumber = Number(day.date.slice(8, 10));
  const overflow = day.entries.length - MAX_VISIBLE_CHIPS;
  const isToday = day.date === today;
  // Warnings are for today and ahead; a day that has passed is only marked if it went below zero (dayWarning.ts).
  const { danger, thresholdCents: judgedAgainst } = dayWarning(day, today, thresholdCents);

  return (
    <div
      role="gridcell"
      aria-selected={isFocused}
      data-date={day.date}
      tabIndex={isFocused ? 0 : -1}
      onFocus={onSelect}
      onClick={() => {
        onSelect();
        onAddTransaction();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onOpenDetail();
        }
      }}
      className={`flex min-h-[7.5rem] cursor-pointer flex-col border-b border-r border-slate-200 p-1 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 ${
        day.inMonth ? 'bg-white hover:bg-indigo-50/40' : 'bg-slate-50/70 text-slate-500 hover:bg-slate-100/70'
      }`}
    >
      <div className="mb-1 flex items-center justify-between px-0.5">
        <span
          className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold ${
            isToday ? 'bg-indigo-600 text-white' : day.inMonth ? 'text-slate-700' : 'text-slate-500'
          }`}
        >
          {/* The cell is named by what it shows (WCAG 2.5.3: voice control users say "29"), with the rest for screen readers. */}
          <span className="sr-only">{formatWeekdayMonth(day.date)} </span>
          {dayNumber}
          <span className="sr-only">{`, ${day.entries.length} ${day.entries.length === 1 ? 'entry' : 'entries'}`}</span>
        </span>
      </div>

      {/* 4px apart: entries are 20px tall, and WCAG 2.2 wants a 24px target or that much room around it. */}
      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-hidden">
        {day.entries.slice(0, MAX_VISIBLE_CHIPS).map((entry, i) => (
          <EntryChip
            key={
              entry.kind === 'transaction'
                ? `t${entry.transaction.id}`
                : `o${entry.occurrence.ruleId}-${entry.occurrence.originalDate}-${i}`
            }
            entry={entry}
            today={today}
            danger={danger}
            onClick={() => onEntryClick(entry)}
          />
        ))}
        {overflow > 0 && (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onOpenDetail();
            }}
            className="rounded px-1 py-0.5 text-left text-[11px] font-medium text-indigo-600 hover:bg-indigo-50"
          >
            +{overflow} more
          </button>
        )}
      </div>

      <div className="mt-1 flex items-center justify-between border-t border-slate-100 px-0.5 pt-1 text-[11px]">
        <span
          className={`tabular-nums ${
            day.netCents === 0 ? 'text-slate-500' : day.netCents > 0 ? 'text-emerald-700' : 'text-rose-600'
          }`}
          title="Day net (credits − debits)"
        >
          {day.netCents === 0 ? '·' : money.cents(day.netCents)}
        </span>
        <BalanceBadge balanceCents={day.endBalanceCents} thresholdCents={judgedAgainst} className="text-[11px]" />
      </div>
    </div>
  );
}
