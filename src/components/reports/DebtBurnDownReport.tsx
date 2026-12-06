import { useState } from 'react';
import type { PayoffStrategy } from '../../types';
import { type BurnDownRange, useDebtBurnDown } from '../../hooks/useDebtBurnDown';
import { formatMonthYear } from '../../services/dateUtils';
import { SPENDING_COLOR, StatTile } from '../ui/dataDisplay';
import { useMoney } from '../ui/useMoney';
import { SecondaryButton } from '../ui/formControls';
import { BurnDownChart, type BurnDownView } from './BurnDownChart';

/** The validated categorical order (dataviz reference palette, light): each debt keeps its colour by account order. */
const DEBT_COLORS = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#4a3aa7', '#e34948'];
const PARTIAL = '#94a3b8';

function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex rounded-lg border border-slate-300 bg-white p-0.5 text-sm font-medium">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          onClick={() => onChange(option.value)}
          className={`rounded-md px-3 py-1 ${value === option.value ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-50'}`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

const month = (yyyyMm: string) => formatMonthYear(`${yyyyMm}-01`);

/**
 * Reports → Debt burn-down: what is owed over time — history, then the
 * payoff plan — with the monthly payment and strategy to play with. Nothing
 * here is saved; it's for seeing what a change would do.
 */
export function DebtBurnDownReport() {
  const money = useMoney();
  const b = useDebtBurnDown();
  const [view, setView] = useState<BurnDownView>('total');
  const [showTable, setShowTable] = useState(false);
  // By lender: one series per company owed, stacked. Otherwise the debts themselves.
  const shown = { series: view === 'stacked' ? b.lenders.series : b.series, points: b.points };
  const colors = Object.fromEntries(shown.series.map(({ accountId }, i) => [accountId, DEBT_COLORS[i % DEBT_COLORS.length]!]));

  if (b.error) {
    return (
      <p role="alert" className="text-sm text-rose-600">
        {b.error}
      </p>
    );
  }
  if (b.loading) return <p className="text-sm text-slate-500">Loading…</p>;
  if (b.series.length === 0) {
    return <p className="rounded-xl border border-dashed border-slate-300 bg-white py-8 text-center text-sm text-slate-500">No cards or loans yet. Connect them with Sync bank, or import a statement file (⋯ › Accounts › Import history).</p>;
  }

  const now = b.points.find((point) => point.kind === 'actual' && point.month === b.thisMonth);
  const plan = b.plan;
  const fromPoint = b.completeFrom ? b.points.find((point) => point.month === b.completeFrom) : undefined;
  const paidDown = now && fromPoint && fromPoint !== now ? fromPoint.totalCents - now.totalCents : null;
  const changed = b.budgetCents !== b.paceCents;

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <h1 className="text-base font-semibold text-slate-900">Debt burn-down</h1>
        <p className="text-xs text-slate-500">
          What you owe on connected cards and loans: month by month so far, then where the payoff plan takes it. Move the monthly payment or switch
          strategy to see what changes; nothing here is saved (Plan › Debt payoff keeps your plan).
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Segmented<BurnDownView> label="Show" value={view} onChange={setView} options={[{ value: 'total', label: 'Total' }, { value: 'stacked', label: 'By lender' }, { value: 'byDebt', label: 'By debt' }]} />
        <Segmented<PayoffStrategy>
          label="Strategy"
          value={b.strategy}
          onChange={b.setStrategy}
          options={[{ value: 'avalanche', label: 'Highest rate first' }, { value: 'snowball', label: 'Smallest balance first' }]}
        />
        <Segmented<BurnDownRange>
          label="History"
          value={b.range}
          onChange={b.setRange}
          options={[{ value: '1y', label: '1 year' }, { value: '2y', label: '2 years' }, { value: 'all', label: 'All' }]}
        />
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
        <label htmlFor="burn-down-payment" className="text-sm font-medium text-slate-700">
          Paying each month
        </label>
        <input
          id="burn-down-payment"
          type="range"
          min={b.sliderMin}
          max={b.sliderMax}
          step={b.step}
          value={b.budgetCents}
          aria-valuetext={money.abs(b.budgetCents)}
          onChange={(e) => b.setBudgetCents(Number(e.target.value))}
          className="min-w-48 flex-1 accent-indigo-600"
        />
        <span className="w-24 text-right text-base font-semibold tabular-nums text-slate-900">{money.abs(b.budgetCents)}</span>
        {changed ? (
          <SecondaryButton onClick={() => b.setBudgetCents(b.paceCents)}>Back to your pace ({money.abs(b.paceCents)})</SecondaryButton>
        ) : (
          <span className="text-xs text-slate-500">your current pace</span>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
        <StatTile label="Owed now" value={money.abs(now?.totalCents ?? 0)} />
        <StatTile
          label="Debt-free"
          value={plan?.debtFreeMonth ? month(plan.debtFreeMonth) : '—'}
          tone={plan && (!plan.feasible || !plan.finishes) ? 'warning' : undefined}
          note={
            !plan
              ? undefined
              : !plan.feasible
                ? `Below the minimums by ${money.abs(plan.shortfallCents)}`
                : !plan.finishes
                  ? 'Interest outpaces this payment'
                  : `${plan.months} months`
          }
        />
        <StatTile label="Interest still to pay" value={plan?.finishes ? money.abs(plan.totalInterestCents) : '—'} note={plan && !plan.finishes && plan.feasible ? `${money.abs(plan.firstYearInterestCents)} in the first year` : undefined} />
        <StatTile
          label={b.completeFrom ? `Paid down since ${month(b.completeFrom)}` : 'Paid down'}
          value={paidDown === null ? '—' : money.abs(paidDown)}
          note={paidDown !== null && paidDown < 0 ? 'more is owed now than then' : 'since every debt was tracked'}
        />
      </div>

      <section aria-label="Debt burn-down chart" className="rounded-xl border border-slate-200 bg-white p-4">
        <ul aria-label="Legend" className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
          {view === 'total' ? (
            <>
              <LegendLine color={SPENDING_COLOR} label="Actual" />
              <LegendLine color={SPENDING_COLOR} label="Plan" dashed />
              {b.partial.length > 0 && <LegendLine color={PARTIAL} label="Some debts not tracked yet" />}
            </>
          ) : view === 'stacked' ? (
            b.lenders.groups.map((group) => (
              <li key={group.name} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-semibold text-slate-700">{group.name}</span>
                <ul aria-label={group.name} className="flex flex-wrap gap-x-3 gap-y-1">
                  {group.accountIds.map((accountId) => (
                    <LegendSwatch key={accountId} color={colors[accountId]!} label={shown.series.find((s) => s.accountId === accountId)!.name} />
                  ))}
                </ul>
              </li>
            ))
          ) : (
            shown.series.map(({ accountId, name }) => <LegendLine key={accountId} color={colors[accountId]!} label={name} />)
          )}
        </ul>
        {b.hiddenFrom && (
          <button type="button" onClick={() => b.setRange('all')} className="mb-2 text-xs font-medium text-indigo-600 hover:underline">
            History goes back to {month(b.hiddenFrom)} — show all
          </button>
        )}
        <BurnDownChart
          untracked={(at) => {
            const point = b.points.find((candidate) => candidate.month === at && candidate.kind === 'actual');
            return point ? b.series.filter(({ accountId }) => point.owedCents[accountId] === null).map(({ name }) => name) : [];
          }}
          points={shown.points}
          series={shown.series}
          view={view}
          groups={view === 'stacked' ? b.lenders.groups : undefined} thisMonth={b.thisMonth} colors={colors} totalColor={SPENDING_COLOR} />
        {b.partial.length > 0 && (
          <p className="mt-2 text-xs text-slate-500">
            History starts later for {b.partial.map((debt) => `${debt.name} (${month(debt.from)})`).join(', ')}, when {b.partial.length === 1 ? 'it was' : 'they were'} connected —
            the gray part of the total leaves {b.partial.length === 1 ? 'it' : 'them'} out. Importing older statements (⋯ › Accounts › Import history) fills it in.
          </p>
        )}
        <button type="button" onClick={() => setShowTable((shown) => !shown)} className="mt-3 text-xs font-medium text-indigo-600 hover:underline">
          {showTable ? 'Hide the table' : 'Show as a table'}
        </button>
        {showTable && (
          <div className="mt-2 max-h-80 overflow-auto">
            <div className="relative overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-white">
                <tr className="border-b border-slate-200 text-left text-slate-500">
                  <th className="py-1 pr-3 font-medium">Month</th>
                  <th className="py-1 pr-3 text-right font-medium">Total</th>
                  {shown.series.map(({ accountId, name }) => (
                    <th key={accountId} className="max-w-28 truncate py-1 pr-3 text-right font-medium" title={name}>
                      {name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.points.map((point) => (
                  <tr key={`${point.kind}-${point.month}`} className="border-b border-slate-100">
                    <td className="py-1 pr-3 text-slate-600">
                      {month(point.month)} {point.kind === 'plan' && <span className="text-slate-500">plan</span>}
                    </td>
                    <td className="py-1 pr-3 text-right font-medium tabular-nums">{money.abs(point.totalCents)}</td>
                    {shown.series.map(({ accountId }) => (
                      <td key={accountId} className="py-1 pr-3 text-right tabular-nums text-slate-700">
                        {point.owedCents[accountId] === null ? '—' : money.abs(point.owedCents[accountId]!)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

/** Areas are keyed by a swatch, lines by a line (the legend mirrors the mark). */
function LegendSwatch({ color, label }: { color: string; label: string }) {
  return (
    <li className="flex items-center gap-1.5">
      <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: color, opacity: 0.8 }} />
      {label}
    </li>
  );
}

function LegendLine({ color, label, dashed = false }: { color: string; label: string; dashed?: boolean }) {
  return (
    <li className="flex items-center gap-1.5">
      <svg width="18" height="6" aria-hidden>
        <line x1="1" x2="17" y1="3" y2="3" stroke={color} strokeWidth={2} strokeLinecap="round" strokeDasharray={dashed ? '4 3' : undefined} />
      </svg>
      {label}
    </li>
  );
}
