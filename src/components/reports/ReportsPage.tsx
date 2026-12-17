import { useState } from 'react';
import type { AccountFilter, AiAggregates, AiInsight, AiNarrative, ISODate, NamedTransaction, ReportPeriod } from '../../types';
import { useAiReport, useCategoryCorrection, useCategoryTransactions, useReportPeriods } from '../../hooks/useAiReport';
import { formatDayLabel, formatFullDate } from '../../services/dateUtils';
import { useMoney } from '../ui/useMoney';
import { BudgetsReport } from './BudgetsReport';
import { DebtBurnDownReport } from './DebtBurnDownReport';
import { NetWorthReport } from './NetWorthReport';
import { YearInReviewReport } from './YearInReviewReport';
import { Bar, Card, INCOME_COLOR, SPENDING_COLOR, StatTile } from '../ui/dataDisplay';
import { Modal } from '../ui/Modal';
import { PrimaryButton, SecondaryButton, SelectInput, TextInput } from '../ui/formControls';
import { CalNote } from '../cal/CalNote';

/**
 * Spending report. Every number is computed live by the server from the
 * database, so changing the period (any month, or a trailing window) is
 * instant and free. The model (Claude on Amazon Bedrock) supplies only the
 * categories it has learned and, on request, a written interpretation of
 * the period being viewed.
 *
 * Chart rules followed here: magnitude is ONE hue (no per-category rainbow);
 * the two-series monthly view uses a validated colorblind-safe pair with a
 * legend; values are always printed in text ink beside the mark, so every
 * chart doubles as its own table view; good/bad is an icon + words, never
 * color alone.
 */

const monthLabel = (month: string) =>
  new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });

function CategoryBars({ aggregates, onSelect }: { aggregates: AiAggregates; onSelect: (category: string) => void }) {
  const { abs: money, percent } = useMoney();
  const rows = aggregates.byCategory.filter((c) => c.spentCents > 0);
  const max = rows[0]?.spentCents ?? 1;
  if (rows.length === 0) return <p className="text-sm text-slate-500">No spending in this period.</p>;
  return (
    <ul className="flex flex-col gap-2">
      {rows.map((row) => {
        const share = aggregates.spendingCents > 0 ? Math.round((row.spentCents / aggregates.spendingCents) * 100) : 0;
        return (
          <li key={row.category}>
            <button
              type="button"
              onClick={() => onSelect(row.category)}
              aria-label={`${row.category} ${money(row.spentCents)} ${percent(share)}: show its transactions`}
              className="grid w-full grid-cols-[minmax(0,11rem)_1fr_auto] items-center gap-3 rounded-md px-1 py-0.5 text-left text-sm hover:bg-indigo-50 focus:bg-indigo-50 focus:outline-none"
            >
            <span className="truncate text-slate-700 underline decoration-slate-300 decoration-dotted underline-offset-4">{row.category}</span>
            <Bar fraction={row.spentCents / max} color={SPENDING_COLOR} label={`${row.category}: ${money(row.spentCents)} (${percent(share)} of spending, ${row.count} transactions)`} />
            <span className="w-28 text-right tabular-nums text-slate-900">
              {money(row.spentCents)} <span className="text-xs text-slate-500">{percent(share)}</span>
            </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function MonthlyTable({ aggregates }: { aggregates: AiAggregates }) {
  const { abs: money, signed: signedMoney } = useMoney();
  const max = Math.max(1, ...aggregates.byMonth.flatMap((m) => [m.incomeCents, m.spendingCents]));
  return (
    <>
      <p className="mb-2 flex gap-4 text-xs text-slate-600">
        <span className="flex items-center gap-1.5"><span className="inline-block h-2 w-3 rounded-sm" style={{ backgroundColor: INCOME_COLOR }} />Income</span>
        <span className="flex items-center gap-1.5"><span className="inline-block h-2 w-3 rounded-sm" style={{ backgroundColor: SPENDING_COLOR }} />Spending</span>
      </p>
      <div className="relative overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
            <th className="pb-1 font-medium">Month</th>
            <th className="w-1/2 pb-1 font-medium"><span className="sr-only">Income and spending bars</span></th>
            <th className="pb-1 text-right font-medium">Income</th>
            <th className="pb-1 text-right font-medium">Spending</th>
            <th className="pb-1 text-right font-medium">Net</th>
          </tr>
        </thead>
        <tbody>
          {aggregates.byMonth.map((m) => (
            <tr key={m.month} className="border-t border-slate-100">
              <td className="py-1.5 pr-2 text-slate-700">{monthLabel(m.month)}</td>
              <td className="py-1.5 pr-3">
                <div className="flex flex-col gap-0.5">
                  <Bar fraction={m.incomeCents / max} color={INCOME_COLOR} label={`${monthLabel(m.month)} income: ${money(m.incomeCents)}`} />
                  <Bar fraction={m.spendingCents / max} color={SPENDING_COLOR} label={`${monthLabel(m.month)} spending: ${money(m.spendingCents)}`} />
                </div>
              </td>
              <td className="py-1.5 text-right tabular-nums text-slate-900">{money(m.incomeCents)}</td>
              <td className="py-1.5 text-right tabular-nums text-slate-900">{money(m.spendingCents)}</td>
              <td className="py-1.5 text-right tabular-nums text-slate-900">{signedMoney(m.incomeCents - m.spendingCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </>
  );
}

/**
 * Inline fix for a wrong merchant name / category. It is about the KIND of transaction, so it covers every one like it —
 * or only the ones of this exact amount, when one kind of bank text covers two things (a card app's fee and the money loaded onto it).
 */
function CorrectionForm({ transaction, categories, onDone }: { transaction: NamedTransaction; categories: string[]; onDone: (message: string | null) => void }) {
  const { correct, saving, error } = useCategoryCorrection();
  const { abs: money } = useMoney();
  // Starts from the name actually shown, so correcting a row the AI never learned isn't a blank box.
  const [merchant, setMerchant] = useState(transaction.displayMerchant);
  const [category, setCategory] = useState(transaction.effectiveCategory ?? '');
  const [sameAmount, setSameAmount] = useState(false);
  const options = category && !categories.includes(category) ? [category, ...categories] : categories;
  const amount = money(transaction.amountCents);

  const save = async () => {
    const result = await correct(transaction.id!, merchant.trim(), category, sameAmount);
    if (!result) return;
    onDone(
      sameAmount
        ? `Saved: ${amount} ones like this are now ${category} — ${result.matchingTransactions} so far, and future ones.`
        : `Saved: ${merchant.trim()} is now ${category} — applies to all ${result.matchingTransactions} transactions like it, and future ones.`,
    );
  };

  return (
    <form
      aria-label="Correct merchant and category"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      className="flex flex-wrap items-end gap-2 bg-slate-50 px-2 py-2"
    >
      {!sameAmount && (
        <label className="min-w-[12rem] flex-1 text-xs text-slate-500">
          Merchant
          <TextInput aria-label="Merchant name" value={merchant} onChange={(e) => setMerchant(e.target.value)} maxLength={80} autoFocus />
        </label>
      )}
      <label className="text-xs text-slate-500">
        Category
        <SelectInput aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}>
          {options.map((option) => (
            <option key={option} value={option}>{option}</option>
          ))}
        </SelectInput>
      </label>
      <PrimaryButton type="submit" disabled={saving || !merchant.trim() || !category}>{saving ? 'Saving…' : 'Save'}</PrimaryButton>
      <SecondaryButton onClick={() => onDone(null)}>Cancel</SecondaryButton>
      <fieldset className="flex w-full flex-wrap gap-x-4 gap-y-1 text-xs text-slate-700">
        <legend className="sr-only">Which transactions</legend>
        <label className="flex items-center gap-1.5">
          <input type="radio" name="correction-scope" checked={!sameAmount} onChange={() => setSameAmount(false)} />
          Every one like this
        </label>
        <label className="flex items-center gap-1.5">
          <input type="radio" name="correction-scope" checked={sameAmount} onChange={() => setSameAmount(true)} />
          Only ones for exactly {amount}
        </label>
      </fieldset>
      <p className="w-full text-xs text-slate-500">
        Bank text: <span className="text-slate-700">{transaction.description}</span>.{' '}
        {sameAmount
          ? 'Use this when the same bank text covers two things, like a fee and money moved. The AI will not change it back.'
          : 'The fix applies to every transaction like this one and the AI will not change it back.'}
      </p>
      {error && <p role="alert" className="w-full text-xs text-rose-700">{error}</p>}
    </form>
  );
}

/**
 * What a category is made of: what each store cost, then the transactions
 * themselves. Picking a store narrows the list; picking a transaction shows
 * it on the calendar.
 */
function CategoryTransactions({
  period,
  category,
  categories,
  onClose,
  onJumpToDate,
  filter,
}: {
  period: ReportPeriod;
  category: string;
  categories: string[];
  onClose: () => void;
  onJumpToDate: (date: ISODate) => void;
  filter: AccountFilter;
}) {
  const { abs: money, signed: signedMoney } = useMoney();
  const { transactions, merchants, error } = useCategoryTransactions(period, category, filter);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [merchantFilter, setMerchantFilter] = useState<string | null>(null);

  const spent = (transactions ?? []).reduce((sum, t) => sum + (t.amountCents < 0 ? -t.amountCents : 0), 0);
  const refunded = (transactions ?? []).reduce((sum, t) => sum + (t.amountCents > 0 ? t.amountCents : 0), 0);
  const shown = merchantFilter ? (transactions ?? []).filter((t) => t.displayMerchant === merchantFilter) : transactions ?? [];
  const biggest = merchants[0]?.netCents ?? 0;

  return (
    <Modal title={`${category} — ${period.label}`} onClose={onClose} wide>
      {error ? (
        <p role="alert" className="text-sm text-rose-700">{error}</p>
      ) : !transactions ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : (
        <>
          <p className="mb-3 text-sm text-slate-700">
            <strong className="font-semibold text-slate-900">{transactions.length}</strong> {transactions.length === 1 ? 'transaction' : 'transactions'} ·{' '}
            <span className="tabular-nums">{money(spent)}</span> spent
            {refunded > 0 && <> · <span className="tabular-nums">{money(refunded)}</span> refunded</>}
            {merchants.length > 1 && <> · {merchants.length} places</>}
          </p>
          {saved && <p role="status" className="mb-2 rounded-lg bg-emerald-50 px-3 py-1.5 text-sm text-emerald-900">{saved}</p>}

          {merchants.length > 1 && (
            <section aria-label="By store" className="mb-3 rounded-lg border border-slate-200">
              <h3 className="border-b border-slate-100 px-3 py-1.5 text-xs font-medium uppercase tracking-wide text-slate-500">
                By store <span className="normal-case text-slate-500">— click one to see just its transactions</span>
              </h3>
              <ul className="max-h-56 overflow-y-auto p-1">
                {merchants.map((m) => {
                  const selected = merchantFilter === m.merchant;
                  return (
                    <li key={m.merchant}>
                      <button
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setMerchantFilter(selected ? null : m.merchant)}
                        aria-label={`${m.merchant}: ${money(m.netCents)} over ${m.count} ${m.count === 1 ? 'transaction' : 'transactions'}`}
                        className={`grid w-full grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 rounded-md px-2 py-1 text-left text-sm ${
                          selected ? 'bg-indigo-100' : 'hover:bg-indigo-50'
                        } focus:bg-indigo-50 focus:outline-none`}
                      >
                        <span className="truncate text-slate-700">{m.merchant}</span>
                        <Bar fraction={biggest > 0 ? m.netCents / biggest : 0} color={SPENDING_COLOR} label="" />
                        <span className="w-32 text-right tabular-nums text-slate-900">
                          {money(m.netCents)}{' '}
                          <span className="text-xs text-slate-500">
                            {m.count}×{m.refundedCents > 0 ? `, ${money(m.refundedCents)} back` : ''}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          <p className="mb-1 flex flex-wrap items-baseline gap-2 text-sm text-slate-700">
            {merchantFilter ? (
              <>
                <span>
                  <strong className="font-semibold text-slate-900">{merchantFilter}</strong> · {shown.length}{' '}
                  {shown.length === 1 ? 'transaction' : 'transactions'}
                </span>
                <button type="button" onClick={() => setMerchantFilter(null)} className="text-xs font-medium text-indigo-700 underline">
                  Show all {transactions.length}
                </button>
              </>
            ) : (
              <span className="text-xs text-slate-500">Click a transaction to see it on the calendar; use Recategorize if the AI got it wrong.</span>
            )}
          </p>

          <ul className="max-h-[50vh] overflow-y-auto border-t border-slate-100">
            {shown.map((t) => (
              <li key={t.id} className="border-b border-slate-100">
                <div className="flex items-baseline">
                  <button
                    type="button"
                    onClick={() => onJumpToDate(t.date)}
                    title={t.description}
                    className="flex min-w-0 flex-1 items-baseline gap-3 px-1 py-1.5 text-left text-sm hover:bg-indigo-50 focus:bg-indigo-50 focus:outline-none"
                  >
                    <span className="w-24 shrink-0 text-slate-500">{formatDayLabel(t.date)}</span>
                    <span className="min-w-0 flex-1 truncate text-slate-800">{t.displayMerchant}</span>
                    <span className={`shrink-0 tabular-nums ${t.amountCents < 0 ? 'text-slate-900' : 'text-emerald-700'}`}>{signedMoney(t.amountCents)}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSaved(null);
                      setEditingId(editingId === t.id ? null : t.id!);
                    }}
                    aria-label={`Recategorize ${t.displayMerchant}`}
                    aria-expanded={editingId === t.id}
                    className="ml-2 shrink-0 rounded px-2 py-0.5 text-xs text-indigo-700 hover:bg-indigo-50"
                  >
                    Recategorize
                  </button>
                </div>
                {editingId === t.id && (
                  <CorrectionForm
                    transaction={t}
                    categories={categories}
                    onDone={(message) => {
                      setEditingId(null);
                      setSaved(message);
                      if (message) setMerchantFilter(null); // the row may have left this category entirely
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  );
}

const INSIGHT_MARK: Record<AiInsight['kind'], { icon: string; label: string; className: string }> = {
  positive: { icon: '✓', label: 'Good news', className: 'bg-emerald-100 text-emerald-800' },
  warning: { icon: '!', label: 'Worth attention', className: 'bg-amber-100 text-amber-900' },
  info: { icon: 'i', label: 'Observation', className: 'bg-slate-100 text-slate-700' },
};

function Narrative({ narrative }: { narrative: AiNarrative }) {
  // The write-up quotes figures; in demo mode `prose` hides them and keeps the words.
  const { abs: money } = useMoney();
  const subscriptionTotal = narrative.subscriptions.reduce((sum, s) => sum + s.monthlyCents, 0);
  return (
    <>
      <Card title="Summary" className="lg:col-span-2">
        <p className="text-sm leading-6 text-slate-700">{narrative.summary}</p>
      </Card>

      <Card title="What stands out" className="lg:col-span-2">
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {narrative.insights.map((insight, i) => {
            const mark = INSIGHT_MARK[insight.kind];
            return (
              <li key={i} className="flex gap-3">
                <span aria-label={mark.label} title={mark.label} className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-bold ${mark.className}`}>
                  {mark.icon}
                </span>
                <div>
                  <p className="text-sm font-medium text-slate-900">{insight.title}</p>
                  <p className="text-sm text-slate-600">{insight.detail}</p>
                </div>
              </li>
            );
          })}
        </ul>
      </Card>

      {narrative.subscriptions.length > 0 && (
        <Card title={`Subscriptions & memberships — about ${money(subscriptionTotal)} / month`}>
          <ul className="flex flex-col gap-1.5 text-sm">
            {narrative.subscriptions.map((s, i) => (
              <li key={i} className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 text-slate-700">
                  {s.merchant}
                  {s.note && <span className="ml-2 text-xs text-slate-500">{s.note}</span>}
                </span>
                <span className="shrink-0 tabular-nums text-slate-900">{money(s.monthlyCents)}/mo</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {narrative.suggestions.length > 0 && (
        <Card title="Ideas">
          <ul className="flex flex-col gap-3">
            {narrative.suggestions.map((s, i) => (
              <li key={i}>
                <p className="text-sm font-medium text-slate-900">
                  {s.title}
                  {s.estimatedMonthlySavingsCents ? <span className="ml-2 text-xs font-normal text-slate-500">≈ {money(s.estimatedMonthlySavingsCents)}/mo</span> : null}
                </p>
                <p className="text-sm text-slate-600">{s.detail}</p>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {narrative.anomalies.length > 0 && (
        <Card title="Worth a second look" className="lg:col-span-2">
          <ul className="flex flex-col gap-2">
            {narrative.anomalies.map((a, i) => (
              <li key={i}>
                <p className="text-sm font-medium text-slate-900">{a.title}</p>
                <p className="text-sm text-slate-600">{a.detail}</p>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}

/**
 * `filter` is the header's account picker: the figures, the category
 * drill-downs and the written analysis are all for the accounts picked (or
 * for all of them); `accountName` is how that selection reads.
 */
type ReportsPageProps = {
  onJumpToDate: (date: ISODate) => void;
  filter?: AccountFilter;
  accountName?: string;
  /** Opens Settings › AI (when no AI service is set up). */
  onOpenSettings?: () => void;
};

/** A Reports page (the header's Reports section picks which): spending, budgets, the debt burn-down, net worth, or the year in review. */
export function ReportsPage({ report = 'spending', ...props }: ReportsPageProps & { report?: 'spending' | 'budgets' | 'burndown' | 'networth' | 'year' }) {
  if (report === 'networth') return <NetWorthReport />;
  if (report === 'year') return <YearInReviewReport />;
  return report === 'spending' ? <SpendingReport {...props} /> : report === 'budgets' ? <BudgetsReport /> : <DebtBurnDownReport />;
}

function SpendingReport({ onJumpToDate, filter = 'all', accountName, onOpenSettings }: ReportsPageProps) {
  const { abs: money, signed: signedMoney, percent } = useMoney();
  const periods = useReportPeriods();
  const [periodId, setPeriodId] = useState('trailing:90');
  const period = periods.find((p) => p.id === periodId) ?? periods[0]!;
  const { status, aggregates, latest, report, error, applied, busy, run, applyCategories } = useAiReport(period, filter);
  const [openCategory, setOpenCategory] = useState<string | null>(null);

  const running = latest?.status === 'running';
  const failure = error ?? (latest?.status === 'error' ? latest.error : null);
  const savingsRate = aggregates && aggregates.incomeCents > 0 ? Math.round((aggregates.netCents / aggregates.incomeCents) * 100) : null;

  return (
    <main className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="mr-auto min-w-0">
          <h1 className="text-base font-semibold text-slate-900">Spending report — {filter === 'all' ? 'all accounts' : (accountName ?? 'these accounts')}</h1>
          <p className="text-xs text-slate-500">
            The figures are calculated here from your transactions, live, for whichever period you pick. The written analysis is by{' '}
            {status ? `${status.modelName} on ${status.serviceName}` : 'the AI service in Settings'}, which only ever sees masked descriptions and totals —
            never account numbers or names.
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          Period
          <SelectInput aria-label="Report period" className="!w-auto" value={period.id} onChange={(e) => setPeriodId(e.target.value)}>
            <optgroup label="By month">
              {periods.filter((p) => p.group === 'month').map((p) => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </optgroup>
            <optgroup label="Trailing">
              {periods.filter((p) => p.group === 'trailing').map((p) => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </optgroup>
          </SelectInput>
        </label>
        <PrimaryButton onClick={() => void run()} disabled={busy || running || status?.configured === false || !aggregates || aggregates.transactionCount === 0}>
          {running ? 'Analyzing…' : report ? 'Re-run AI analysis' : 'Run AI analysis'}
        </PrimaryButton>
      </div>

      {status?.configured === false && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm text-indigo-900">
          <span>To get the written analysis, connect an AI service in Settings › AI (an Anthropic, OpenAI or Amazon Bedrock key).</span>
          {onOpenSettings && (
            <button type="button" onClick={onOpenSettings} className="font-semibold underline">
              Set up AI
            </button>
          )}
        </p>
      )}
      {running && (
        <CalNote pose="thinking" role="status" className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700">
          {latest?.progress ?? 'Working…'}{' '}
          <span className="text-slate-500">
            A first run takes about five minutes because every kind of transaction is categorized once; after that it only writes the analysis and
            finishes in a minute or two. You can leave this page.
          </span>
        </CalNote>
      )}
      {failure && (
        <CalNote pose="concerned" role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {failure}
        </CalNote>
      )}

      {aggregates && aggregates.transactionCount === 0 && (
        <p className="rounded-xl border border-dashed border-slate-300 px-4 py-10 text-center text-sm text-slate-500">
          No transactions in {period.label}.
        </p>
      )}

      {aggregates && aggregates.transactionCount > 0 && (
        <>
          <p className="text-xs text-slate-500">
            {formatFullDate(aggregates.periodStart)} – {formatFullDate(aggregates.periodEnd)} · {aggregates.transactionCount} transactions
            {aggregates.uncategorizedCount > 0 && ` · ${aggregates.uncategorizedCount} not yet categorized (run the AI analysis to categorize them)`}
          </p>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label="Income" value={money(aggregates.incomeCents)} />
            <StatTile label="Spending" value={money(aggregates.spendingCents)} />
            <StatTile
              label="Net"
              value={signedMoney(aggregates.netCents)}
              note={`${aggregates.netCents >= 0 ? '▲ Saved' : '▼ Overspent'}${savingsRate !== null ? ` · ${percent(Math.abs(savingsRate))} of income` : ''}`}
            />
            <StatTile label="Fees & interest" value={money(aggregates.feesCents)} note={`${money(aggregates.internalTransferCents)} in own-account transfers excluded`} />
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {report?.payload ? (
              <>
                <p className="text-xs text-slate-500 lg:col-span-2">
                  AI analysis of {formatFullDate(report.periodStart)} – {formatFullDate(report.periodEnd)}, written{' '}
                  {new Date(report.finishedAt ?? report.startedAt).toLocaleString()}
                  {report.usage && ` · ${(report.usage.inputTokens + report.usage.outputTokens).toLocaleString()} tokens in ${report.usage.requests} requests`}
                </p>
                {status?.lastCorrectionAt && status.lastCorrectionAt > (report.finishedAt ?? report.startedAt) && (
                  <p role="note" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900 lg:col-span-2">
                    You corrected a category after this analysis was written, so its wording may be out of date. The figures on this page are already
                    current; re-run the AI analysis to refresh the commentary.
                  </p>
                )}
                <Narrative narrative={report.payload.narrative} />
              </>
            ) : (
              !running && (
                <p className="rounded-xl border border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-600 lg:col-span-2">
                  No AI analysis has been written for {period.label} yet. The figures below are live; choose <strong className="font-medium">Run AI analysis</strong>{' '}
                  for a written summary, subscriptions, anomalies and suggestions.
                </p>
              )
            )}

            <Card title="Spending by category">
              <CategoryBars aggregates={aggregates} onSelect={setOpenCategory} />
            </Card>

            <Card title="Month by month">
              <MonthlyTable aggregates={aggregates} />
            </Card>

            <Card title="Where the money went">
              <ol className="flex flex-col gap-1.5 text-sm">
                {aggregates.topMerchants.map((m) => (
                  <li key={m.merchant} className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate text-slate-700">
                      {m.merchant} <span className="text-xs text-slate-500">{m.category} · {m.count}×</span>
                    </span>
                    <span className="shrink-0 tabular-nums text-slate-900">{money(m.spentCents)}</span>
                  </li>
                ))}
              </ol>
            </Card>

            <Card title="Largest purchases">
              <ol className="flex flex-col gap-1.5 text-sm">
                {aggregates.largest.map((l, i) => (
                  <li key={i} className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate text-slate-700">
                      {l.merchant} <span className="text-xs text-slate-500">{l.category} · {formatFullDate(l.date)}</span>
                    </span>
                    <span className="shrink-0 tabular-nums text-slate-900">{money(-l.amountCents)}</span>
                  </li>
                ))}
              </ol>
            </Card>
          </div>

          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">
            <p className="mr-auto min-w-0">
              Save the AI's categories onto your transactions? Only transactions you haven't categorized are filled in, and low-confidence guesses are
              skipped.
              {applied !== null && <strong className="ml-2 font-medium text-slate-900">Updated {applied} transactions.</strong>}
            </p>
            <SecondaryButton onClick={() => void applyCategories()} disabled={busy}>
              Apply categories
            </SecondaryButton>
          </div>
        </>
      )}

      {openCategory !== null && (
        <CategoryTransactions
          key={filter === 'all' ? 'all' : filter.join(',')}
          filter={filter}
          period={period}
          category={openCategory}
          categories={status?.categories ?? []}
          onClose={() => setOpenCategory(null)}
          onJumpToDate={(date) => {
            setOpenCategory(null);
            onJumpToDate(date);
          }}
        />
      )}
    </main>
  );
}
