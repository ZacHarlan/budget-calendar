import { useState } from 'react';
import { type NetWorthRange, useNetWorth } from '../../hooks/useNetWorth';
import { formatMonthYear } from '../../services/dateUtils';
import { Card, SPENDING_COLOR, StatTile } from '../ui/dataDisplay';
import { useMoney } from '../ui/useMoney';
import { NetWorthChart } from './NetWorthChart';

const month = (yyyyMm: string) => formatMonthYear(`${yyyyMm}-01`);

const RANGES: { value: NetWorthRange; label: string }[] = [
  { value: '1y', label: '1 year' },
  { value: '2y', label: '2 years' },
  { value: 'all', label: 'All' },
];

/**
 * Reports → Net worth: what the connected accounts hold minus what the cards
 * and loans owe, month by month. Always every account (not the header's
 * filter). One line, with the figures in tiles above and a table below; a
 * change is only stated between two months that both count every account.
 */
export function NetWorthReport() {
  const money = useMoney();
  const w = useNetWorth();
  const [showAccounts, setShowAccounts] = useState(false);
  /** A level, not a change: no plus sign, a real minus. */
  const level = (cents: number) => `${cents < 0 ? '−' : ''}${money.abs(cents)}`;
  const change = (value: { fromMonth: string; cents: number } | null, since: string) =>
    value ? { value: money.signed(value.cents), note: `since ${since === 'month' ? 'the end of ' : ''}${month(value.fromMonth)}` } : { value: '—', note: 'not enough history yet' };

  if (w.loading) return <p className="text-sm text-slate-500">Adding up your accounts…</p>;
  if (w.error) {
    return (
      <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
        {w.error}
      </p>
    );
  }
  const { now } = w;
  if (!now) {
    return (
      <p className="rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500">
        No accounts yet. Connect your bank or import a statement, and net worth shows here.
      </p>
    );
  }
  const lastMonth = change(w.sinceLastMonth, 'month');
  const lastYear = change(w.sinceLastYear, 'year');
  const untracked = (yyyyMm: string) => {
    const point = w.points.find((candidate) => candidate.month === yyyyMm);
    return point ? w.accounts.filter(({ accountId }) => point.balanceCents[accountId] === null).map(({ name }) => name) : [];
  };
  const newestFirst = [...w.points].reverse();

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="mr-auto min-w-0">
          <h1 className="text-base font-semibold text-slate-900">Net worth</h1>
          <p className="text-xs text-slate-500">
            What your connected accounts hold, minus what your cards and loans owe, at the end of each month (this month: today). Always every
            account, whatever the header&apos;s filter says. A home, a car or investments that aren&apos;t connected here aren&apos;t in it.
          </p>
        </div>
        <div role="radiogroup" aria-label="History" className="flex rounded-lg border border-slate-300 bg-white p-0.5 text-sm font-medium">
          {RANGES.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={w.range === option.value}
              onClick={() => w.setRange(option.value)}
              className={`rounded-md px-3 py-1 ${w.range === option.value ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-50'}`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Net worth today" value={level(now.netCents)} note={`${level(now.ownedCents)} held − ${money.abs(now.owedCents)} owed`} />
        <StatTile label="Since last month" value={lastMonth.value} note={lastMonth.note} />
        <StatTile label="Over a year" value={lastYear.value} note={lastYear.note} />
        <StatTile
          label="Since it was all counted"
          value={w.sinceStart ? money.signed(w.sinceStart.cents) : '—'}
          note={w.sinceStart ? `since ${month(w.sinceStart.fromMonth)}, the first month with every account` : 'this is the first month with every account'}
        />
      </div>

      <Card title="Net worth, month by month">
        <NetWorthChart points={w.points} thisMonth={w.thisMonth} color={SPENDING_COLOR} untracked={untracked} />
        {w.partial.length > 0 && (
          <p className="mt-2 text-xs text-slate-500">
            <span aria-hidden="true" className="mr-1 inline-block h-0.5 w-4 rounded align-middle" style={{ backgroundColor: '#94a3b8' }} />
            Gray months leave an account out, because its history starts later: {w.partial.map((account) => `${account.name} (from ${month(account.from)})`).join(', ')}.
            Importing older statements (⋯ › Accounts › Import history) fills them in.
          </p>
        )}
        {w.hiddenFrom && (
          <p className="mt-2 text-xs text-slate-500">
            History goes back to {month(w.hiddenFrom)}.{' '}
            <button type="button" onClick={() => w.setRange('all')} className="font-medium text-indigo-600 hover:underline">
              Show all of it
            </button>
          </p>
        )}
      </Card>

      <Card title="The months">
        <label className="mb-2 flex items-center gap-2 text-xs text-slate-600">
          <input type="checkbox" checked={showAccounts} onChange={(event) => setShowAccounts(event.target.checked)} />
          Show each account
        </label>
        <div className="relative overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                <th className="pb-1 font-medium">Month</th>
                {showAccounts &&
                  w.accounts.map((account) => (
                    <th key={account.accountId} className="pb-1 pl-3 text-right font-medium normal-case">
                      {account.name}
                    </th>
                  ))}
                <th className="pb-1 pl-3 text-right font-medium">Held</th>
                <th className="pb-1 pl-3 text-right font-medium">Owed</th>
                <th className="pb-1 pl-3 text-right font-medium">Net worth</th>
              </tr>
            </thead>
            <tbody>
              {newestFirst.map((point) => (
                <tr key={point.month} className="border-t border-slate-100">
                  <td className="py-1 pr-2 text-slate-700">
                    {month(point.month)}
                    {point.month === w.thisMonth && <span className="ml-1 text-xs text-slate-500">today</span>}
                    {!point.complete && <span className="ml-1 text-xs text-slate-500">not every account yet</span>}
                  </td>
                  {showAccounts &&
                    w.accounts.map((account) => {
                      const cents = point.balanceCents[account.accountId];
                      return (
                        <td key={account.accountId} className="py-1 pl-3 text-right tabular-nums text-slate-600">
                          {cents === null || cents === undefined ? '—' : level(cents)}
                        </td>
                      );
                    })}
                  <td className="py-1 pl-3 text-right tabular-nums text-slate-900">{level(point.ownedCents)}</td>
                  <td className="py-1 pl-3 text-right tabular-nums text-slate-900">{money.abs(point.owedCents)}</td>
                  <td className={`py-1 pl-3 text-right font-medium tabular-nums ${point.complete ? 'text-slate-900' : 'text-slate-500'}`}>{level(point.netCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
