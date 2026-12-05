import { useYearInReview } from '../../hooks/useYearInReview';
import { formatFullDate, formatMonthYear, formatShortDate } from '../../services/dateUtils';
import type { YearInReview } from '../../types';
import { Bar, Card, INCOME_COLOR, SPENDING_COLOR, StatTile } from '../ui/dataDisplay';
import { SelectInput } from '../ui/formControls';
import { useMoney } from '../ui/useMoney';

const month = (yyyyMm: string) => formatMonthYear(`${yyyyMm}-01`);

/** Under this much either way, two years' figures are "about the same". */
const SAME_WITHIN_CENTS = 100;

/**
 * Reports → Year in review: what a year came to, on one page — what came in,
 * went out and was kept, where it went (beside the year before), the months,
 * the biggest stores and purchases, and where net worth and debt started and
 * ended. Every figure is the live Reports summary or the net worth months
 * (services/yearInReview.ts); no model, nothing saved. Chart rules as on
 * Spending: one hue for magnitude, the validated pair with a legend for in
 * and out, every value in text beside its bar, and a change said in words.
 */
export function YearInReviewReport() {
  const money = useMoney();
  const { loading, error, years, year, setYear, review } = useYearInReview();
  /** A level, not a change: no plus sign, a real minus. */
  const level = (cents: number) => `${cents < 0 ? '−' : ''}${money.abs(cents)}`;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="mr-auto min-w-0">
          <h1 className="text-base font-semibold text-slate-900">Year in review</h1>
          <p className="text-xs text-slate-500">
            What a year came to: the same totals as Reports → Spending, with the year before beside them where your history goes back that far.
            Every account, whatever the header&apos;s filter says. Transfers and card payments aren&apos;t income or spending.
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          Year
          <SelectInput aria-label="Year" className="!w-auto" value={year} onChange={(event) => setYear(Number(event.target.value))}>
            {years.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </SelectInput>
        </label>
      </div>

      {error && (
        <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </p>
      )}
      {loading && <p className="text-sm text-slate-500">Adding up {year}…</p>}
      {review && !review.hasData && (
        <p className="rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500">Nothing in {review.year} yet.</p>
      )}
      {review?.hasData && <Review review={review} level={level} />}
    </div>
  );
}

function Review({ review, level }: { review: YearInReview; level: (cents: number) => string }) {
  const money = useMoney();
  const { before } = review;
  const lastYear = review.year - 1;
  /** What the year before is called: the same days of it, for a year under way. */
  const than = review.partial ? `the same days of ${lastYear}` : String(lastYear);
  const versus = (now: number, earlier: number | undefined) => {
    if (earlier === undefined) return undefined;
    const difference = now - earlier;
    if (Math.abs(difference) < SAME_WITHIN_CENTS) return `about the same as ${than}`;
    return `${money.abs(difference)} ${difference > 0 ? 'more' : 'less'} than ${than}`;
  };
  const maxCategory = review.categories[0]?.spentCents ?? 1;
  const scale = Math.max(1, ...review.months.flatMap((row) => [row.incomeCents, row.spendingCents]));
  const worth = review.worth;
  const owedChange = worth ? worth.owedEndCents - worth.owedStartCents : 0;

  return (
    <>
      <p className="text-sm text-slate-600">
        {review.partial
          ? `${review.year} so far: ${formatFullDate(review.periodStart)} through ${formatFullDate(review.periodEnd)}.`
          : `All of ${review.year}.`}
        {!before && ` There is no ${lastYear} to compare with: your history doesn't go back to its start.`}
      </p>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Came in" value={money.abs(review.incomeCents)} note={versus(review.incomeCents, before?.incomeCents)} />
        <StatTile label="Went out" value={money.abs(review.spendingCents)} note={versus(review.spendingCents, before?.spendingCents)} />
        <StatTile
          label={review.keptCents >= 0 ? 'Kept' : 'Spent beyond income'}
          value={money.abs(review.keptCents)}
          tone={review.keptCents < 0 ? 'warning' : undefined}
          note={review.keptCents >= 0 && review.keptShare !== undefined ? `${money.percent(review.keptShare)} of what came in` : review.keptCents < 0 ? 'more went out than came in' : undefined}
        />
        <StatTile
          label="Net worth"
          value={worth ? money.signed(worth.netEndCents - worth.netStartCents) : '—'}
          note={worth ? `${level(worth.netStartCents)} → ${level(worth.netEndCents)}` : 'needs every account from the December before'}
        />
      </div>

      <Card title="Where it went">
        <ul className="flex flex-col gap-2">
          {review.categories.map((row) => {
            const change = row.beforeCents === undefined ? undefined : row.beforeCents === 0 ? `nothing in ${than}` : versus(row.spentCents, row.beforeCents);
            return (
              <li key={row.category} className="grid grid-cols-[minmax(0,11rem)_1fr_auto] items-center gap-x-3 text-sm">
                <span className="truncate text-slate-700">{row.category}</span>
                <Bar fraction={row.spentCents / maxCategory} color={SPENDING_COLOR} label={`${row.category}: ${money.abs(row.spentCents)}`} />
                <span className="w-28 text-right tabular-nums text-slate-900">{money.abs(row.spentCents)}</span>
                {change && <span className="col-span-3 text-right text-xs text-slate-500">{change}</span>}
              </li>
            );
          })}
        </ul>
        {review.restCents > 0 && <p className="mt-2 text-xs text-slate-500">Everything else: {money.abs(review.restCents)}.</p>}
        {review.feesCents > 0 && <p className="mt-1 text-xs text-slate-500">Fees and interest came to {money.abs(review.feesCents)}.</p>}
      </Card>

      <Card title="Month by month">
        <div className="relative overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
              <th className="pb-1 font-medium">Month</th>
              <th className="pb-1 font-medium">
                <span className="sr-only">In and out bars</span>
              </th>
              <th className="pb-1 text-right font-medium">In</th>
              <th className="pb-1 text-right font-medium">Out</th>
              <th className="pb-1 text-right font-medium">Kept</th>
            </tr>
          </thead>
          <tbody>
            {review.months.map((row) => (
              <tr key={row.month} className="border-t border-slate-100">
                <td className="py-1.5 pr-2 text-slate-700">{month(row.month)}</td>
                <td className="w-1/3 py-1.5 pr-3">
                  <div className="flex flex-col gap-0.5">
                    <Bar fraction={row.incomeCents / scale} color={INCOME_COLOR} label={`${month(row.month)} in: ${money.abs(row.incomeCents)}`} />
                    <Bar fraction={row.spendingCents / scale} color={SPENDING_COLOR} label={`${month(row.month)} out: ${money.abs(row.spendingCents)}`} />
                  </div>
                </td>
                <td className="py-1.5 text-right tabular-nums text-slate-900">{money.abs(row.incomeCents)}</td>
                <td className="py-1.5 text-right tabular-nums text-slate-900">{money.abs(row.spendingCents)}</td>
                <td className={`py-1.5 text-right tabular-nums ${row.keptCents < 0 ? 'text-rose-700' : 'text-slate-900'}`}>{money.signed(row.keptCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
        <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-2 w-3 rounded-sm" style={{ backgroundColor: INCOME_COLOR }} />
            In
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-2 w-3 rounded-sm" style={{ backgroundColor: SPENDING_COLOR }} />
            Out
          </span>
          {review.bestMonth && (
            <span>
              Best month: {month(review.bestMonth.month)} ({money.signed(review.bestMonth.keptCents)} kept).
            </span>
          )}
          {review.dearestMonth && (
            <span>
              Most spent: {month(review.dearestMonth.month)} ({money.abs(review.dearestMonth.spendingCents)}).
            </span>
          )}
        </p>
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title="Biggest stores">
          {review.stores.length === 0 ? (
            <p className="text-sm text-slate-500">No spending this year.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-slate-100 text-sm">
              {review.stores.map((store) => (
                <li key={store.merchant} className="flex items-baseline justify-between gap-3 py-1.5">
                  <span className="min-w-0 truncate text-slate-800">
                    {store.merchant}
                    <span className="ml-2 text-xs text-slate-400">
                      {store.count} {store.count === 1 ? 'purchase' : 'purchases'}
                    </span>
                  </span>
                  <span className="shrink-0 tabular-nums text-slate-900">{money.abs(store.spentCents)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Biggest purchases">
          {review.purchases.length === 0 ? (
            <p className="text-sm text-slate-500">No spending this year.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-slate-100 text-sm">
              {review.purchases.map((purchase, i) => (
                <li key={`${purchase.date}-${i}`} className="flex items-baseline justify-between gap-3 py-1.5">
                  <span className="min-w-0 truncate text-slate-800">
                    {purchase.merchant}
                    <span className="ml-2 text-xs text-slate-400">{formatShortDate(purchase.date)}</span>
                  </span>
                  <span className="shrink-0 tabular-nums text-slate-900">{money.abs(purchase.cents)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card title="Debt and net worth">
        {worth ? (
          <ul className="flex flex-col gap-1 text-sm text-slate-700">
            <li>
              Net worth went from <strong className="font-semibold tabular-nums">{level(worth.netStartCents)}</strong> at the end of {month(worth.fromMonth)} to{' '}
              <strong className="font-semibold tabular-nums">{level(worth.netEndCents)}</strong> {review.partial ? 'today' : `at the end of ${month(worth.toMonth)}`}:{' '}
              {money.signed(worth.netEndCents - worth.netStartCents)}.
            </li>
            <li>
              What you owe went from <strong className="font-semibold tabular-nums">{money.abs(worth.owedStartCents)}</strong> to{' '}
              <strong className="font-semibold tabular-nums">{money.abs(worth.owedEndCents)}</strong>:{' '}
              {owedChange === 0 ? 'no change' : owedChange < 0 ? `${money.abs(owedChange)} paid down` : `${money.abs(owedChange)} more owed`}.
            </li>
          </ul>
        ) : (
          <p className="text-sm text-slate-500">
            This needs every account&apos;s balance from the end of December {lastYear}, and at least one account&apos;s history starts later. Reports → Net
            worth shows which; importing older statements fills it in.
          </p>
        )}
      </Card>
    </>
  );
}
