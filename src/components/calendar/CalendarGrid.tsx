import { useEffect, useRef, useState } from 'react';
import type { CalendarEntry, DayData, ISODate } from '../../types';
import { addDaysISO, monthStartISO } from '../../services/dateUtils';
import { DayCell } from './DayCell';

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

interface CalendarGridProps {
  weeks: DayData[][];
  monthAnchor: ISODate;
  today: ISODate;
  /** The low-balance threshold, or null when the balance in view is not cash (a card, a loan, net worth): no warnings then. */
  thresholdCents: number | null;
  onMonthChange: (anchor: ISODate) => void;
  onAddTransaction: (date: ISODate) => void;
  onOpenDetail: (date: ISODate) => void;
  onEntryClick: (entry: CalendarEntry) => void;
}

/**
 * Outlook-style month grid with roving-tabindex keyboard navigation:
 * arrow keys move the focused day (crossing month edges navigates months),
 * Enter/Space opens the day-detail panel.
 */
export function CalendarGrid({
  weeks,
  monthAnchor,
  today,
  thresholdCents,
  onMonthChange,
  onAddTransaction,
  onOpenDetail,
  onEntryClick,
}: CalendarGridProps) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [focusedDate, setFocusedDate] = useState<ISODate>(monthAnchor);
  const pendingFocus = useRef(false);

  // Keep the focused day inside the displayed month when the month changes.
  useEffect(() => {
    setFocusedDate((current) =>
      monthStartISO(current) === monthStartISO(monthAnchor) ? current : monthAnchor,
    );
  }, [monthAnchor]);

  useEffect(() => {
    if (!pendingFocus.current) return;
    pendingFocus.current = false;
    gridRef.current
      ?.querySelector<HTMLElement>(`[data-date="${focusedDate}"]`)
      ?.focus();
  }, [focusedDate, weeks]);

  const moveFocus = (days: number) => {
    const next = addDaysISO(focusedDate, days);
    pendingFocus.current = true;
    setFocusedDate(next);
    if (monthStartISO(next) !== monthStartISO(monthAnchor)) {
      onMonthChange(monthStartISO(next));
    }
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    const moves: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
    };
    const delta = moves[event.key];
    if (delta !== undefined) {
      event.preventDefault();
      moveFocus(delta);
    }
  };

  return (
    <div
      ref={gridRef}
      role="grid"
      aria-label="Month calendar"
      onKeyDown={onKeyDown}
      className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm"
    >
      <div role="row" className="grid grid-cols-7 border-b border-slate-200 bg-slate-50">
        {WEEKDAY_LABELS.map((label) => (
          <div
            key={label}
            role="columnheader"
            className="px-2 py-2 text-center text-xs font-semibold uppercase tracking-wide text-slate-500"
          >
            {label}
          </div>
        ))}
      </div>
      {weeks.map((week) => (
        <div role="row" key={week[0]?.date} className="grid grid-cols-7">
          {week.map((day) => (
            <DayCell
              key={day.date}
              day={day}
              today={today}
              isFocused={day.date === focusedDate}
              thresholdCents={thresholdCents}
              onSelect={() => setFocusedDate(day.date)}
              onAddTransaction={() => onAddTransaction(day.date)}
              onOpenDetail={() => onOpenDetail(day.date)}
              onEntryClick={onEntryClick}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
