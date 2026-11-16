import { useContext } from 'react';
import type { CalendarEntry, ISODate } from '../../types';
import { SearchHighlightContext } from '../search/SearchHighlightContext';
import { useMoney } from '../ui/useMoney';

/**
 * Chip color coding (user-defined scheme), in precedence order:
 *   1. recurring expense (projected recurring debit)      → purple
 *   2. deposit (any credit, actual or projected)          → green
 *   3. future withdrawal (non-recurring debit after today)→ red
 *   4. posted withdrawal (debit on/before today)          → blue
 * Projected recurring chips additionally keep the dashed border and
 * recurrence icon so projections stay distinguishable from actuals.
 */
type EntryTone = 'recurring-expense' | 'deposit' | 'future-withdrawal' | 'past-withdrawal';

function classifyEntry(entry: CalendarEntry, today: ISODate): EntryTone {
  const isOccurrence = entry.kind === 'occurrence';
  const amountCents = isOccurrence ? entry.occurrence.amountCents : entry.transaction.amountCents;
  const date = isOccurrence ? entry.occurrence.date : entry.transaction.date;
  if (amountCents >= 0) return 'deposit';
  if (isOccurrence) return 'recurring-expense';
  return date > today ? 'future-withdrawal' : 'past-withdrawal';
}

interface ToneStyle {
  amount: string;
  solidChip: string;
  dashedBorder: string;
  /** Background used behind the dashed border on projected occurrences. */
  dashedChip: string;
  label: string;
}

const TONE_STYLES: Record<EntryTone, ToneStyle> = {
  'recurring-expense': {
    amount: 'text-purple-700',
    solidChip: 'bg-purple-50',
    dashedBorder: 'border-purple-400',
    dashedChip: 'bg-white',
    label: 'recurring expense',
  },
  deposit: {
    amount: 'text-emerald-800',
    solidChip: 'bg-emerald-100',
    dashedBorder: 'border-emerald-500',
    dashedChip: 'bg-emerald-50',
    label: 'deposit',
  },
  'future-withdrawal': {
    amount: 'text-rose-600',
    solidChip: 'bg-rose-50',
    dashedBorder: 'border-rose-400',
    dashedChip: 'bg-white',
    label: 'upcoming withdrawal',
  },
  'past-withdrawal': {
    amount: 'text-blue-700',
    solidChip: 'bg-blue-50',
    dashedBorder: 'border-blue-400',
    dashedChip: 'bg-white',
    label: 'posted withdrawal',
  },
};

interface EntryChipProps {
  entry: CalendarEntry;
  today: ISODate;
  /**
   * True while the day's running balance is below the low-balance
   * threshold: every entry renders red (overriding its tone) until the
   * balance ends a day above the threshold again.
   */
  danger?: boolean;
  onClick: () => void;
  compact?: boolean;
  /** Room for the parsed description's context ("Payroll", "Maple Groves, KS") after the name. */
  showContext?: boolean;
}

const DANGER_STYLE: ToneStyle = {
  amount: 'text-rose-600',
  solidChip: 'bg-rose-50',
  dashedBorder: 'border-rose-400',
  dashedChip: 'bg-white',
  label: 'low balance',
};

export function EntryChip({ entry, today, danger = false, onClick, compact = false, showContext = false }: EntryChipProps) {
  const money = useMoney();
  const isOccurrence = entry.kind === 'occurrence';
  // A chip that matches the active search gets a ring, wherever it is shown.
  const searchMatches = useContext(SearchHighlightContext);
  const isSearchMatch = entry.kind === 'transaction' && entry.transaction.id !== undefined && searchMatches.has(entry.transaction.id);
  const description = isOccurrence ? entry.occurrence.description : entry.transaction.description;
  // Parsed bank text: the chip shows the readable name; the original stays one hover away.
  const display = entry.kind === 'transaction' ? entry.display : undefined;
  // What this counts under in reports: the user's category, else the AI's (occurrences carry their own).
  const category = entry.kind === 'transaction' ? entry.transaction.effectiveCategory : entry.occurrence.category;
  // Payees stay readable in demo mode; figures inside bank text do not.
  const name = (display?.title ?? description) || '(no description)';
  const context = [category, display?.detail, display?.method, display?.location].filter(Boolean).join(' · ');
  const amountCents = isOccurrence ? entry.occurrence.amountCents : entry.transaction.amountCents;
  const sign = amountCents >= 0 ? '+' : '−';
  const tone = classifyEntry(entry, today);
  // Deposits are exempt from the low-balance override: money coming in
  // stays green even while the balance is below the threshold.
  const dangerApplies = danger && tone !== 'deposit';
  const style = dangerApplies ? DANGER_STYLE : TONE_STYLES[tone];

  return (
    <button
      type="button"
      data-tone={tone}
      data-danger={dangerApplies || undefined}
      data-search-match={isSearchMatch || undefined}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      title={
        `${name} · ${sign}${money.abs(amountCents)} (${style.label}${isOccurrence ? ', scheduled' : ''})` +
        (context ? `\n${context}` : '') +
        (display ? `\nBank text: ${display.raw}` : '')
      }
      className={`flex w-full min-w-0 items-center gap-1 rounded px-1 py-0.5 text-left text-[11px] leading-4 hover:opacity-75 ${
        isOccurrence ? `border border-dashed ${style.dashedBorder} ${style.dashedChip}` : style.solidChip
      } ${compact ? '' : 'sm:px-1.5'} ${isSearchMatch ? 'ring-2 ring-amber-400 ring-offset-1' : ''}`}
    >
      {isOccurrence && (
        <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-label="Scheduled recurring" className={`shrink-0 ${style.amount}`}>
          <path d="M2 6a4 4 0 0 1 6.8-2.8M10 6a4 4 0 0 1-6.8 2.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          <path d="M8.6 1v2.4H6.2M3.4 11V8.6h2.4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
      <span className="min-w-0 flex-1 truncate text-slate-700">
        {name}
        {showContext && (category ?? display?.detail ?? display?.location) && (
          <span className="ml-1.5 text-slate-400">{category ?? display?.detail ?? display?.location ?? ''}</span>
        )}
      </span>
      <span className={`shrink-0 font-medium tabular-nums ${style.amount}`}>
        {sign}
        {money.abs(amountCents)}
      </span>
    </button>
  );
}
