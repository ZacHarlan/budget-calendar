import { useState } from 'react';
import type { AccountFilter, DetectedRecurring, ForecastMonth, IrregularEstimate, OverdueItem, WhatIfItem } from '../../types';
import { useForecast } from '../../hooks/useForecast';
import { useSettings } from '../../hooks/useSettings';
import { formatFullDate, formatMonthYear, formatShortDate } from '../../services/dateUtils';
import { useMoney } from '../ui/useMoney';
import { Bar, Card, INCOME_COLOR, SPENDING_COLOR, StatTile } from '../ui/dataDisplay';
import { PrimaryButton, SelectInput } from '../ui/formControls';
import { GoalsCard } from './GoalsCard';
import { OccasionsCard } from './OccasionsCard';
import { WhatIfCard } from './WhatIfCard';

/**
 * What is expected to come in and go out over the months ahead.
 *
 * Everything here is derived from what has actually happened: repeating
 * payments are found in the history, and the user confirms them before they
 * count. Nothing is predicted from a guess, and the projection is the same
 * one the calendar draws, so the two always agree.
 */

const HORIZONS = [3, 6, 12];

const monthLabel = (month: string) => formatMonthYear(`${month}-01`);

/** The balance's change in a typical month: whole months only — the current one is part history, part forecast. */
function averageNetOfWholeMonths(months: ForecastMonth[]): number {
  const whole = months.filter((month) => !month.actual);
  const counted = whole.length > 0 ? whole : months;
  return Math.round(counted.reduce((sum, month) => sum + month.netCents, 0) / Math.max(1, counted.length));
}

/**
 * A month's whole picture: for the current month, what already happened
 * (`actual`) plus what is still expected; for later months, all expected.
 */
const monthTotals = (month: ForecastMonth) => ({
  incomeCents: month.incomeCents + (month.actual?.incomeCents ?? 0),
  expenseCents: month.expenseCents + (month.actual?.expenseCents ?? 0),
  transfersNetCents: month.transfersNetCents + (month.actual?.transfersNetCents ?? 0),
  netCents: month.netCents + (month.actual?.netCents ?? 0),
});

/** `threshold` is null when the balance in view is not cash (a card, a loan, net worth): no low point is an overdraft then. */
function MonthRow({ month, scale, threshold }: { month: ForecastMonth; scale: number; threshold: number | null }) {
  const { abs: money, signed } = useMoney();
  const short = threshold !== null && month.lowBalanceCents < threshold;
  const total = monthTotals(month);
  const { actual } = month;
  /** The whole month's figure, with what already happened beneath it on the current month. */
  const cell = (value: string, soFar: string | null, tone = 'text-slate-900') => (
    <td className={`py-1.5 text-right tabular-nums ${tone}`}>
      {value}
      {soFar !== null && <span className="block text-xs text-slate-500">{soFar} so far</span>}
    </td>
  );
  return (
    <tr className="border-t border-slate-100 align-top">
      <td className="py-1.5 pr-2 text-slate-700">
        {monthLabel(month.month)}
        {actual && <span className="block text-xs text-slate-500">through {formatShortDate(actual.through)} + rest of month</span>}
      </td>
      <td className="w-1/4 py-1.5 pr-3">
        <div className="flex flex-col gap-0.5">
          <Bar fraction={total.incomeCents / scale} color={INCOME_COLOR} label={`${monthLabel(month.month)} income: ${money(total.incomeCents)}`} />
          <Bar fraction={total.expenseCents / scale} color={SPENDING_COLOR} label={`${monthLabel(month.month)} expenses: ${money(total.expenseCents)}`} />
        </div>
      </td>
      {cell(money(total.incomeCents), actual ? money(actual.incomeCents) : null)}
      {cell(money(total.expenseCents), actual ? money(actual.expenseCents) : null)}
      {cell(signed(total.transfersNetCents), actual ? signed(actual.transfersNetCents) : null, 'text-slate-600')}
      {cell(signed(total.netCents), actual ? signed(actual.netCents) : null, total.netCents < 0 ? 'text-rose-700' : 'text-slate-900')}
      <td className="py-1.5 text-right tabular-nums text-slate-900">{signed(month.endBalanceCents)}</td>
      <td className={`py-1.5 text-right tabular-nums ${short ? 'font-semibold text-rose-700' : 'text-slate-500'}`}>
        {short && <span aria-hidden="true">⚠ </span>}
        {signed(month.lowBalanceCents)}
        <span className="ml-1 text-xs text-slate-400">{formatShortDate(month.lowDate)}</span>
      </td>
    </tr>
  );
}

function RecurringList({
  title,
  items,
  included,
  onToggle,
}: {
  title: string;
  items: DetectedRecurring[];
  included: ReadonlySet<string>;
  onToggle: (key: string) => void;
}) {
  const { signed } = useMoney();
  if (items.length === 0) return null;
  return (
    <Card title={title}>
      <ul className="flex flex-col gap-1">
        {items.map((item) => (
          <li key={item.key}>
            <label className="flex cursor-pointer items-baseline gap-2 rounded-md px-1 py-1 text-sm hover:bg-indigo-50">
              <input
                type="checkbox"
                checked={included.has(item.key)}
                onChange={() => onToggle(item.key)}
                aria-label={`Include ${item.description} in the forecast`}
                className="mt-1 shrink-0"
              />
              <span className="min-w-0 flex-1">
                <span className="truncate text-slate-800">{item.description}</span>
                <span className="ml-2 text-xs text-slate-400">
                  {item.cadenceLabel} · seen {item.occurrences}×{item.confidence < 0.75 ? ' · less certain' : ''}
                </span>
              </span>
              <span className={`shrink-0 tabular-nums ${item.amountCents >= 0 ? 'text-emerald-700' : 'text-slate-900'}`}>{signed(item.amountCents)}</span>
            </label>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Bills and pay that should have happened by now and have not — the late fee before it lands. */
function NeedsAttention({ items }: { items: OverdueItem[] }) {
  const { signed } = useMoney();
  if (items.length === 0) return null;
  return (
    <section aria-label="Needs attention" className="rounded-xl border border-amber-300 bg-amber-50 p-4">
      <h2 className="mb-2 text-sm font-semibold text-amber-950">
        <span aria-hidden="true">⚠ </span>Needs attention
      </h2>
      <ul className="flex flex-col gap-1.5 text-sm text-amber-950">
        {items.map((item) => (
          <li key={item.key} className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span>
              <strong className="font-semibold">{item.description}</strong>{' '}
              {item.kind === 'bill' ? 'usually goes out' : 'usually comes in'} around {formatFullDate(item.expectedDate)} — nothing matching
              yet, {item.daysLate} days on.
              {item.kind === 'bill' && <span className="text-amber-800"> Check it was paid, or a late fee may follow.</span>}
            </span>
            <span className="tabular-nums">{signed(item.expectedCents)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Where the undated, everyday money goes — the lever that actually moves the forecast. */
function EverydaySpending({ irregular }: { irregular: IrregularEstimate }) {
  const { abs: money } = useMoney();
  const top = irregular.spendByCategory.slice(0, 10);
  const max = top[0]?.centsPerMonth ?? 0;
  if (top.length === 0) return null;
  const { lowCents, highCents } = irregular.spendRange;
  return (
    <Card title={`Everyday spending — about ${money(irregular.spendCentsPerMonth)} a month`}>
      <ul className="flex flex-col gap-1.5">
        {top.map((row) => (
          <li key={row.category} className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 text-sm">
            <span className="truncate text-slate-700">{row.category}</span>
            <Bar fraction={max > 0 ? row.centsPerMonth / max : 0} color={SPENDING_COLOR} label={`${row.category}: ${money(row.centsPerMonth)} a month`} />
            <span className="w-24 text-right tabular-nums text-slate-900">{money(row.centsPerMonth)}</span>
          </li>
        ))}
      </ul>
      {highCents > lowCents && (
        <p className="mt-2 text-xs text-slate-500">
          It has ranged from {money(lowCents)} to {money(highCents)} in a 30-day stretch, so a single month can land well either side of the
          average.
        </p>
      )}
    </Card>
  );
}

export function ForecastPage({ filter }: { filter: AccountFilter }) {
  const { abs: money, signed } = useMoney();
  const [months, setMonths] = useState(6);
  // What-ifs live here and nowhere else: gone when the page closes, never saved.
  const [whatIf, setWhatIf] = useState<WhatIfItem[]>([]);
  const { loading, error, detected, included, toggle, savedRuleCount, irregular, forecast, comparison, overdraftRelevant, overdue, saving, save } =
    useForecast(months, filter, whatIf);
  const { settings } = useSettings();
  const [saved, setSaved] = useState<number | null>(null);

  const income = detected.filter((item) => item.amountCents > 0 && !item.internal);
  const expenses = detected.filter((item) => item.amountCents < 0 && !item.internal);
  const internal = detected.filter((item) => item.internal);
  const chosen = detected.filter((item) => included.has(item.key)).length;
  const threshold = settings.lowBalanceThresholdCents;
  const scale = Math.max(1, ...(forecast?.months ?? []).map(monthTotals).flatMap((m) => [m.incomeCents, m.expenseCents]));
  // Only a deposit account can overdraw; with cards and loans in view the balance is a net-worth figure.
  const shortfall = overdraftRelevant && forecast !== null && forecast.low.balanceCents < threshold;

  return (
    <main className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="mr-auto min-w-0">
          <h1 className="text-base font-semibold text-slate-900">Forecast</h1>
          <p className="text-xs text-slate-500">
            {overdraftRelevant
              ? ''
              : filter === 'all'
                ? 'All accounts together, debts included — a net-worth view. Pick a checking account in the header to see overdraft risk. '
                : 'This account is owed (a card, loan or line of credit): its balance is what is left to pay, so a low point is not an overdraft. '}
            What is expected in and out, based on what actually repeats in your history. Tick an item to include it; the figures update as you
            choose. Saving adds them as recurring entries so the calendar shows them too.
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          Look ahead
          <SelectInput aria-label="Forecast horizon" className="!w-auto" value={months} onChange={(e) => setMonths(Number(e.target.value))}>
            {HORIZONS.map((option) => (
              <option key={option} value={option}>
                {option} months
              </option>
            ))}
          </SelectInput>
        </label>
        <PrimaryButton
          onClick={() =>
            void save().then((count) => {
              if (count > 0) setSaved(count);
            })
          }
          disabled={saving || chosen === 0}
        >
          {saving ? 'Adding…' : `Add ${chosen} to the calendar`}
        </PrimaryButton>
      </div>

      {error && (
        <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </p>
      )}
      {saved !== null && (
        <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          Added {saved} recurring {saved === 1 ? 'entry' : 'entries'}. They now appear on the calendar and in its running balance.
        </p>
      )}
      {loading && <p className="text-sm text-slate-500">Working out what repeats…</p>}
      <NeedsAttention items={overdue} />

      {forecast && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            <StatTile label="Balance today" value={signed(forecast.startBalanceCents)} note={`${savedRuleCount} saved recurring ${savedRuleCount === 1 ? 'entry' : 'entries'}`} />
            <StatTile
              label="Lowest point ahead"
              value={signed(forecast.low.balanceCents)}
              note={formatFullDate(forecast.low.date)}
              tone={shortfall ? 'warning' : undefined}
            />
            <StatTile
              label="Expected each month"
              value={signed(averageNetOfWholeMonths(forecast.months))}
              note={`includes ~${money(irregular.incomeCentsPerMonth)}/mo other income, ~${money(irregular.spendCentsPerMonth)}/mo everyday spending`}
            />
          </div>

          {shortfall && (
            <p role="note" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              On <strong className="font-semibold">{formatFullDate(forecast.low.date)}</strong> the balance is projected to reach{' '}
              <strong className="font-semibold">{signed(forecast.low.balanceCents)}</strong>, below your {money(threshold)} threshold. Moving a due
              date, or holding that much back, avoids the overdraft fee.
            </p>
          )}

          <Card title="Month by month">
            {forecast.months.length === 0 ? (
              <p className="text-sm text-slate-500">Nothing to project yet.</p>
            ) : (
              // Eight columns: below the table's minimum width it scrolls in its box rather than pressing the figures together.
              <div className="relative overflow-x-auto">
              <table className="w-full min-w-[44rem] text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                    <th className="pb-1 font-medium">Month</th>
                    <th className="pb-1 font-medium">
                      <span className="sr-only">Income and expense bars</span>
                    </th>
                    <th className="pb-1 text-right font-medium">In</th>
                    <th className="pb-1 text-right font-medium">Out</th>
                    <th className="pb-1 text-right font-medium" title="Card and loan payments, and money moved between your own accounts">
                      Cards &amp; transfers
                    </th>
                    <th className="pb-1 text-right font-medium">Net</th>
                    <th className="pb-1 text-right font-medium">End balance</th>
                    <th className="pb-1 text-right font-medium">Low point</th>
                  </tr>
                </thead>
                <tbody>
                  {forecast.months.map((month) => (
                    <MonthRow key={month.month} month={month} scale={scale} threshold={overdraftRelevant ? threshold : null} />
                  ))}
                </tbody>
              </table>
              </div>
            )}
            <p className="mt-2 flex gap-4 text-xs text-slate-600">
              <span className="flex items-center gap-1.5">
                <span className="inline-block h-2 w-3 rounded-sm" style={{ backgroundColor: INCOME_COLOR }} />
                Expected in
              </span>
              <span className="flex items-center gap-1.5">
                <span className="inline-block h-2 w-3 rounded-sm" style={{ backgroundColor: SPENDING_COLOR }} />
                Expected out
              </span>
              <span className="text-slate-400">In and Out include the averages that have no fixed date — about {money(irregular.incomeCentsPerMonth)}/month of irregular income and{' '}
                {money(irregular.spendCentsPerMonth)}/month of everyday spending — groceries, meals, shopping — averaged from the last 90 days, because bills alone would show a surplus you never see. Occasions count on their own days, not in that average. Cards &amp; transfers are card and loan payments and moves between your own accounts: not spending, but they move the balance, so Net = In − Out + Cards &amp; transfers. This month adds what already happened (so far) to what is still expected from tomorrow on.</span>
            </p>
          </Card>

          <WhatIfCard items={whatIf} onChange={setWhatIf} comparison={comparison} threshold={overdraftRelevant ? threshold : null} />

          <EverydaySpending irregular={irregular} />

          <OccasionsCard />

          <GoalsCard />

          {detected.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500">
              {savedRuleCount > 0
                ? 'Everything that repeats is already saved as a recurring entry.'
                : 'Nothing repeats often enough to predict yet. Three or more similar payments at a steady rhythm are needed.'}
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <RecurringList title="Expected income" items={income} included={included} onToggle={toggle} />
              <RecurringList title="Expected expenses" items={expenses} included={included} onToggle={toggle} />
              <RecurringList title="Transfers and card payments" items={internal} included={included} onToggle={toggle} />
            </div>
          )}
        </>
      )}
    </main>
  );
}
