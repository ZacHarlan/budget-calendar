import { useState } from 'react';
import { addDaysISO, formatFullDate, formatMonthYear, todayISO } from '../../services/dateUtils';
import { parseDollarsToCents } from '../../services/money';
import type { WhatIfComparison, WhatIfItem } from '../../types';
import { Card } from '../ui/dataDisplay';
import { PrimaryButton, SecondaryButton, SelectInput, TextInput } from '../ui/formControls';
import { useMoney } from '../ui/useMoney';

/** At most this many at once: a comparison, not a second budget. */
const MAX_ITEMS = 8;

interface Draft {
  label: string;
  kind: WhatIfItem['kind'];
  direction: 'out' | 'in';
  amount: string;
  date: string;
}

/**
 * What if — a pretend purchase, payment or change in pay, tried against the
 * forecast: where each month would end up and how low the balance would get,
 * beside the plan as it stands. Nothing here is saved; it is gone when the
 * page closes (services/whatIf.ts).
 *
 * `threshold` is null when the balance in view is not cash (a card, a loan,
 * net worth): no low point is an overdraft then.
 */
export function WhatIfCard({
  items,
  onChange,
  comparison,
  threshold,
}: {
  items: WhatIfItem[];
  onChange: (next: WhatIfItem[]) => void;
  comparison: WhatIfComparison | null;
  threshold: number | null;
}) {
  const { abs: money, signed } = useMoney();
  const today = todayISO();
  const tomorrow = addDaysISO(today, 1);
  const blank = (): Draft => ({ label: '', kind: 'monthly', direction: 'out', amount: '', date: tomorrow });
  const [draft, setDraft] = useState<Draft>(blank);
  const [problem, setProblem] = useState<string | null>(null);
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });

  const add = () => {
    const cents = parseDollarsToCents(draft.amount);
    if (cents === null || cents <= 0) return setProblem('Enter an amount, like 600.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date) || draft.date <= today) return setProblem('Pick a day after today.');
    if (items.length >= MAX_ITEMS) return setProblem(`Up to ${MAX_ITEMS} at a time. Remove one first.`);
    setProblem(null);
    const label = draft.label.trim() || (draft.direction === 'out' ? 'Money out' : 'Money in');
    onChange([...items, { id: `${Date.now()}-${items.length}`, label, kind: draft.kind, amountCents: draft.direction === 'out' ? -cents : cents, date: draft.date }]);
    setDraft(blank());
  };

  const shortBefore = comparison !== null && threshold !== null && comparison.low.balanceCents < threshold;
  const shortWith = comparison !== null && threshold !== null && comparison.lowWith.balanceCents < threshold;

  return (
    <Card title="What if">
      <p className="mb-3 text-sm text-slate-600">
        Try a purchase, a new payment or a change in pay against the forecast — &ldquo;a $600 car payment&rdquo;, &ldquo;$300 less each
        month&rdquo;, &ldquo;a $2,000 repair in March&rdquo;. Nothing here is saved or added to the calendar.
      </p>

      <form
        aria-label="Add a what-if"
        className="grid grid-cols-1 gap-2 sm:grid-cols-[2fr_1.3fr_1.1fr_1fr_1.3fr_auto]"
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <TextInput aria-label="What" placeholder="e.g. Car payment" value={draft.label} onChange={(e) => set({ label: e.target.value })} />
        <SelectInput aria-label="How often" value={draft.kind} onChange={(e) => set({ kind: e.target.value as WhatIfItem['kind'] })}>
          <option value="monthly">Every month</option>
          <option value="once">One time</option>
        </SelectInput>
        <SelectInput aria-label="Money out or in" value={draft.direction} onChange={(e) => set({ direction: e.target.value as Draft['direction'] })}>
          <option value="out">Money out</option>
          <option value="in">Money in</option>
        </SelectInput>
        <TextInput aria-label="Amount ($)" inputMode="decimal" placeholder="Amount $" value={draft.amount} onChange={(e) => set({ amount: e.target.value })} />
        <TextInput aria-label={draft.kind === 'once' ? 'On' : 'Starting'} type="date" min={tomorrow} value={draft.date} onChange={(e) => set({ date: e.target.value })} />
        <PrimaryButton type="submit">Try it</PrimaryButton>
      </form>
      {problem && (
        <p role="alert" className="mt-2 text-sm text-rose-600">
          {problem}
        </p>
      )}

      {items.length > 0 && (
        <>
          <ul aria-label="What-ifs being tried" className="mt-3 flex flex-col divide-y divide-slate-100">
            {items.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-sm">
                <span className="min-w-0 flex-1 font-medium text-slate-800">{item.label}</span>
                <span className="text-slate-600">
                  {item.kind === 'once' ? `once, on ${formatFullDate(item.date)}` : `every month from ${formatFullDate(item.date)}`}
                </span>
                <span className={`w-24 text-right tabular-nums ${item.amountCents >= 0 ? 'text-emerald-700' : 'text-slate-900'}`}>{signed(item.amountCents)}</span>
                <button
                  type="button"
                  onClick={() => onChange(items.filter((other) => other.id !== item.id))}
                  aria-label={`Remove ${item.label}`}
                  className="rounded px-2 py-0.5 text-xs font-medium text-rose-600 hover:bg-rose-50"
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>

          {comparison && (
            <>
              <p role="status" className={`mt-3 rounded-lg px-3 py-2 text-sm ${shortWith ? 'border border-amber-200 bg-amber-50 text-amber-900' : 'bg-slate-50 text-slate-700'}`}>
                {shortWith && <span aria-hidden="true">⚠ </span>}
                Lowest point: <strong className="font-semibold tabular-nums">{signed(comparison.lowWith.balanceCents)}</strong> on{' '}
                {formatFullDate(comparison.lowWith.date)} — as planned it is <span className="tabular-nums">{signed(comparison.low.balanceCents)}</span> on{' '}
                {formatFullDate(comparison.low.date)}.
                {threshold !== null &&
                  (shortWith
                    ? shortBefore
                      ? ` Both are below your ${money(threshold)} threshold.`
                      : ` That is below your ${money(threshold)} threshold; the plan as it stands is not.`
                    : ` It stays above your ${money(threshold)} threshold.`)}
              </p>
              <div className="relative overflow-x-auto">
              <table aria-label="What-if, month by month" className="mt-2 w-full text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                    <th className="pb-1 font-medium">Month</th>
                    <th className="pb-1 text-right font-medium">End balance as planned</th>
                    <th className="pb-1 text-right font-medium">With what-if</th>
                    <th className="pb-1 text-right font-medium">Difference</th>
                  </tr>
                </thead>
                <tbody>
                  {comparison.months.map((month) => (
                    <tr key={month.month} className="border-t border-slate-100">
                      <td className="py-1 pr-2 text-slate-700">{formatMonthYear(`${month.month}-01`)}</td>
                      <td className="py-1 text-right tabular-nums text-slate-500">{signed(month.endBalanceCents)}</td>
                      <td className="py-1 text-right tabular-nums text-slate-900">{signed(month.withCents)}</td>
                      <td className={`py-1 text-right tabular-nums ${month.differenceCents < 0 ? 'text-rose-700' : month.differenceCents > 0 ? 'text-emerald-700' : 'text-slate-500'}`}>
                        {signed(month.differenceCents)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </>
          )}
          <div className="mt-3 flex justify-end">
            <SecondaryButton onClick={() => onChange([])}>Clear all</SecondaryButton>
          </div>
        </>
      )}
    </Card>
  );
}
