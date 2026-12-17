import type { ForecastAccuracy, ForecastAccuracyMonth } from '../../types';
import { formatMonthYear } from '../../services/dateUtils';
import { Card } from '../ui/dataDisplay';
import { useMoney } from '../ui/useMoney';

/**
 * How right the forecast has been: for each of the last three whole months,
 * where it said the month would end (the day before it began) beside where it
 * did (services/forecastAccuracy.ts). `accuracy` is null while it is checked.
 */

const NOT_JUDGED: Record<Extract<ForecastAccuracyMonth, { judgeable: false }>['reason'], string> = {
  'connected-later': 'Not checked: an account was connected later',
  'no-history': 'Not checked: no history before it',
};

function summary(accuracy: ForecastAccuracy, money: (cents: number) => string): string {
  const judged = accuracy.months.filter((month) => month.judgeable).length;
  if (accuracy.averageOffCents === null) return 'There isn’t enough history before these months to check yet.';
  const span = judged === accuracy.months.length ? `Over the last ${judged} months` : `Over the ${judged === 1 ? 'one month' : `${judged} months`} it could check`;
  return `${span} the forecast was within ${money(accuracy.averageOffCents)} of the real month-end balance on average.`;
}

export function ForecastAccuracyCard({ accuracy }: { accuracy: ForecastAccuracy | 'failed' | null }) {
  const { abs: money, signed } = useMoney();
  return (
    <Card title="How right was the forecast?">
      {accuracy === null ? (
        <p className="text-sm text-slate-500">Checking…</p>
      ) : accuracy === 'failed' ? (
        <p className="text-sm text-slate-500">This couldn’t be checked just now. The rest of the forecast is unaffected.</p>
      ) : (
        <>
          <p className="text-sm text-slate-700">{summary(accuracy, money)}</p>
          <div className="relative overflow-x-auto">
          <table aria-label="Forecast against what happened" className="mt-2 w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                <th className="pb-1 font-medium">Month</th>
                <th className="pb-1 pl-2 text-right font-medium">Expected end</th>
                <th className="pb-1 pl-2 text-right font-medium">Actual</th>
                <th className="pb-1 pl-2 text-right font-medium">Off by</th>
              </tr>
            </thead>
            <tbody>
              {accuracy.months.map((month) => (
                <tr key={month.month} className="border-t border-slate-100 align-top">
                  <td className="py-1.5 pr-2 text-slate-700">{formatMonthYear(`${month.month}-01`)}</td>
                  {month.judgeable ? (
                    <>
                      <td className="py-1.5 pl-2 text-right tabular-nums text-slate-900">
                        {signed(month.expectedEndCents)}
                        <span className="block text-xs text-slate-500">low {signed(month.expectedLowCents)}</span>
                      </td>
                      <td className="py-1.5 pl-2 text-right tabular-nums text-slate-900">
                        {signed(month.actualEndCents)}
                        <span className="block text-xs text-slate-500">low {signed(month.actualLowCents)}</span>
                      </td>
                      <td className="py-1.5 pl-2 text-right tabular-nums text-slate-900">{signed(month.offByCents)}</td>
                    </>
                  ) : (
                    <td colSpan={3} className="py-1.5 text-right text-slate-500">
                      {NOT_JUDGED[month.reason]}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          <p className="mt-2 text-xs text-slate-500">What the forecast said the day before each month began. + means the month ended higher.</p>
        </>
      )}
    </Card>
  );
}
