import { useMoney } from '../ui/useMoney';

interface BalanceBadgeProps {
  balanceCents: number;
  /** The low-balance threshold, or null when the balance in view is not cash (a card, a loan, net worth): no warnings then. */
  thresholdCents: number | null;
  className?: string;
}

/**
 * Running projected balance readout. Below the threshold it is given the
 * total renders red (the danger state also cascades red onto the day's
 * entries — see EntryChip); below zero it additionally shows the warning
 * icon. The caller decides what a day is held against (dayWarning.ts): the
 * low-balance threshold from today on, zero for a day that has passed.
 */
export function BalanceBadge({ balanceCents, thresholdCents, className = '' }: BalanceBadgeProps) {
  const money = useMoney();
  // A card or loan is negative by nature: without a threshold there is no overdraft to warn about.
  const negative = thresholdCents !== null && balanceCents < 0;
  const low = thresholdCents !== null && balanceCents < thresholdCents;
  const tone = low ? 'text-rose-600' : 'text-slate-600';

  return (
    <span
      className={`inline-flex items-center gap-0.5 font-semibold tabular-nums ${tone} ${className}`}
      title={
        negative
          ? 'Projected balance below zero'
          : low
            ? 'Projected balance below low-balance threshold'
            : 'Projected end-of-day balance'
      }
    >
      {negative && (
        <svg width="11" height="11" viewBox="0 0 12 12" fill="currentColor" aria-label="Overdraft warning" className="shrink-0">
          <path d="M6 1 11.5 10.5H.5L6 1Zm-.6 3.5h1.2v3H5.4v-3Zm0 4h1.2v1.2H5.4V8.5Z" />
        </svg>
      )}
      {money.cents(balanceCents)}
    </span>
  );
}
