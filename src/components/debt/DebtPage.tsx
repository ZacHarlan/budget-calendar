import { useEffect, useId, useState } from 'react';
import type { PayoffDebt, PayoffResult } from '../../types';
import { usePayoff } from '../../hooks/usePayoff';
import { formatFullDate, formatMonthYear } from '../../services/dateUtils';
import { centsToDollarString, parseDollarsToCents, parsePercentToBasisPoints } from '../../services/money';
import { useMoney } from '../ui/useMoney';
import { Card, StatTile } from '../ui/dataDisplay';
import { SecondaryButton, TextInput } from '../ui/formControls';

/**
 * Getting out of debt: what is owed, what it costs, and when it ends at a
 * given monthly budget. Every figure is simulated month by month from the
 * debts' own terms — set by the user or estimated from their history, and
 * labelled as such.
 */

const month = (yyyyMm: string) => formatMonthYear(`${yyyyMm}-01`);
const years = (months: number) => (months < 12 ? `${months} months` : `${Math.floor(months / 12)} yr${months >= 24 ? 's' : ''}${months % 12 ? ` ${months % 12} mo` : ''}`);

/**
 * Edits one term; saves on Enter or when it loses focus — but only what was
 * actually typed. Passing through the box (Tab) saves nothing, and an
 * untouched box follows its value as it changes (a fresh estimate, another
 * tab), even while it has focus. What cannot be read is said, not dropped;
 * a value equal to the saved one saves nothing; a save that fails leaves
 * the typed text there to try again. Escape puts the saved value back.
 */
function TermInput({
  label,
  value,
  suffix,
  parse,
  invalidMessage,
  onSave,
}: {
  label: string;
  value: string;
  suffix?: string;
  parse: (text: string) => number | null;
  invalidMessage: string;
  /** Resolves true once saved (false when the save failed — the page shows why). */
  onSave: (parsed: number) => Promise<boolean>;
}) {
  /** What the person typed; null while the box just shows the saved value. */
  const [draft, setDraft] = useState<string | null>(null);
  /** A save in flight: Enter and blur wait for it. */
  const [saving, setSaving] = useState(false);
  /** The value when a save succeeded: the draft gives way once the saved value arrives. */
  const [savedOver, setSavedOver] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const messageId = useId();

  useEffect(() => {
    if (savedOver !== null && value !== savedOver) {
      setDraft(null);
      setSavedOver(null);
    }
  }, [value, savedOver]);

  const commit = async () => {
    if (draft === null || saving) return;
    const text = draft.trim();
    const parsed = parse(text);
    // The saved value, however it was typed ("7.250" for 7.25): nothing to save.
    if (text === value || (parsed !== null && parsed === parse(value))) {
      setDraft(null);
      setInvalid(false);
      return;
    }
    if (parsed === null) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setSaving(true);
    const saved = await onSave(parsed);
    setSaving(false);
    if (saved) setSavedOver(value);
  };

  return (
    <span className="inline-flex flex-col items-end">
      <span className="inline-flex items-center gap-1">
        <TextInput
          aria-label={label}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? messageId : undefined}
          inputMode="decimal"
          className={`!w-20 !px-2 !py-0.5 text-right ${invalid ? '!border-rose-500' : ''}`}
          value={draft ?? value}
          onChange={(e) => {
            setDraft(e.target.value);
            setSavedOver(null);
            setInvalid(false);
          }}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void commit();
            if (e.key === 'Escape') {
              setDraft(null);
              setInvalid(false);
            }
          }}
        />
        {suffix && <span className="text-xs text-slate-500">{suffix}</span>}
      </span>
      {invalid && (
        <span id={messageId} className="mt-0.5 text-xs text-rose-700">
          {invalidMessage}
        </span>
      )}
    </span>
  );
}

function DebtRow({ debt, result, onSave }: { debt: PayoffDebt; result: PayoffResult | null; onSave: ReturnType<typeof usePayoff>['updateTerms'] }) {
  const { abs: money } = useMoney();
  const outcome = result?.perDebt.find((row) => row.accountId === debt.accountId);
  return (
    <tr className="border-t border-slate-100 align-top">
      <td className="py-2 pr-2 text-sm text-slate-800">
        {outcome && <span className="mr-1 text-xs text-slate-500">{outcome.order}.</span>}
        {debt.name}
      </td>
      <td className="py-2 pr-3 text-right text-sm tabular-nums text-slate-900">{money(debt.owedCents)}</td>
      <td className="py-2 pr-3 text-right">
        <TermInput
          label={`Interest rate for ${debt.name}`}
          value={debt.aprSource === 'unknown' ? '' : (debt.aprBps / 100).toFixed(2)}
          suffix="%"
          parse={parsePercentToBasisPoints}
          invalidMessage="Enter a rate like 7.25"
          onSave={(bps) => onSave(debt.accountId, { aprBps: bps })}
        />
        <p className={`mt-0.5 text-xs ${debt.aprSource === 'unknown' ? 'font-medium text-amber-700' : 'text-slate-500'}`}>
          {debt.aprSource === 'unknown' ? 'enter it — counted as 0%' : debt.aprSource === 'estimated' ? 'estimated from interest charged' : 'set by you'}
        </p>
      </td>
      <td className="py-2 pr-3 text-right">
        <TermInput
          label={`Minimum payment for ${debt.name}`}
          value={centsToDollarString(debt.minimumCents)}
          suffix="/mo"
          parse={parseDollarsToCents}
          invalidMessage="Enter an amount like 125.00"
          onSave={(cents) => onSave(debt.accountId, { minimumPaymentCents: cents })}
        />
        <p className="mt-0.5 text-xs text-slate-500">{debt.minimumSource === 'estimated' ? 'estimated' : 'set by you'}</p>
      </td>
      <td className="py-2 text-right text-sm text-slate-700">
        {outcome?.paidOffMonth ? month(outcome.paidOffMonth) : '—'}
        {/* A plan that never finishes has no honest lifetime interest to show. */}
        {result?.finishes && outcome && outcome.interestCents > 0 && <p className="text-xs text-slate-500">{money(outcome.interestCents)} interest</p>}
      </td>
    </tr>
  );
}

export function DebtPage() {
  const { abs: money } = useMoney();
  const payoff = usePayoff();
  const { debts, plan, withExtra, otherStrategy, strategy, budgetCents, extraCents } = payoff;
  const [budgetText, setBudgetText] = useState<string | null>(null);
  const [extraText, setExtraText] = useState('');

  const totalOwed = debts.reduce((sum, debt) => sum + debt.owedCents, 0);
  const unknownRates = debts.filter((debt) => debt.aprSource === 'unknown');

  return (
    <main className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="mr-auto min-w-0">
          <h1 className="text-base font-semibold text-slate-900">Debt payoff</h1>
          <p className="text-xs text-slate-500">
            Every minimum is paid each month, and everything left of the budget goes to one debt at a time. When a debt clears, its payment
            rolls on to the next.
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          Each month toward debt $
          <TextInput
            aria-label="Monthly budget toward debt"
            inputMode="decimal"
            className="!w-28"
            value={budgetText ?? centsToDollarString(budgetCents)}
            onChange={(e) => setBudgetText(e.target.value)}
            onBlur={() => {
              const cents = budgetText === null ? null : parseDollarsToCents(budgetText);
              if (cents !== null) payoff.setBudgetCents(cents);
              setBudgetText(null);
            }}
          />
        </label>
        <div role="radiogroup" aria-label="Payoff strategy" className="flex rounded-lg border border-slate-300 bg-white p-0.5 text-sm">
          {(
            [
              ['avalanche', 'Highest rate first'],
              ['snowball', 'Smallest balance first'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={strategy === value}
              onClick={() => payoff.setStrategy(value)}
              className={`rounded-md px-3 py-1 ${strategy === value ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-50'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {payoff.error && (
        <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {payoff.error}
        </p>
      )}
      {payoff.loading && <p className="text-sm text-slate-500">Adding it up…</p>}

      {!payoff.loading && debts.length === 0 && (
        <p className="rounded-xl border border-dashed border-slate-300 px-4 py-10 text-center text-sm text-slate-500">
          No connected account owes anything right now.
        </p>
      )}

      {plan && debts.length > 0 && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label="Owed" value={money(totalOwed)} note={`across ${debts.length} connected ${debts.length === 1 ? 'debt' : 'debts'}`} />
            <StatTile
              label="Debt-free"
              value={plan.feasible && plan.finishes && plan.debtFreeMonth ? month(plan.debtFreeMonth) : 'Never'}
              note={plan.feasible && plan.finishes ? `in ${years(plan.months)}` : 'at this budget'}
              tone={plan.feasible && plan.finishes ? undefined : 'warning'}
            />
            {plan.feasible && !plan.finishes ? (
              <StatTile label="Interest in the next year" value={money(plan.firstYearInterestCents)} note="and growing: the balance never clears at this budget" tone="warning" />
            ) : (
              <StatTile label="Interest along the way" value={plan.feasible ? money(plan.totalInterestCents) : '—'} />
            )}
            <StatTile label="Minimums" value={money(plan.minimumsCents)} note="the least that must go out each month" />
          </div>

          {!plan.feasible && (
            <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
              {money(budgetCents)} a month does not cover the minimums. It needs at least {money(plan.shortfallCents)} more, or payments will be
              missed.
            </p>
          )}
          {plan.feasible && !plan.finishes && (
            <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
              At {money(budgetCents)} a month the interest keeps pace with the payments, so the balance never reaches zero.
            </p>
          )}
          {unknownRates.length > 0 && (
            <p role="note" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              No interest shows on {unknownRates.map((debt) => debt.name).join(', ')} — loan interest is usually folded into the payment. Enter
              its rate below; until then it is counted as 0%, which makes the plan look better than it is.
            </p>
          )}

          <Card title="Your debts, in the order extra money goes to them">
            <div className="relative overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                  <th className="pb-1 font-medium">Debt</th>
                  <th className="pb-1 pr-3 text-right font-medium">Owed</th>
                  <th className="pb-1 pr-3 text-right font-medium">Rate</th>
                  <th className="pb-1 pr-3 text-right font-medium">Minimum</th>
                  <th className="pb-1 text-right font-medium">Paid off</th>
                </tr>
              </thead>
              <tbody>
                {[...debts]
                  .sort((a, b) => (plan.perDebt.find((r) => r.accountId === a.accountId)?.order ?? 0) - (plan.perDebt.find((r) => r.accountId === b.accountId)?.order ?? 0))
                  .map((debt) => (
                    <DebtRow key={debt.accountId} debt={debt} result={plan} onSave={payoff.updateTerms} />
                  ))}
              </tbody>
            </table>
            </div>
            {otherStrategy?.feasible && otherStrategy.finishes && plan.feasible && plan.finishes && (
              <p className="mt-3 text-xs text-slate-500">
                {strategy === 'avalanche' ? 'Smallest balance first' : 'Highest rate first'} would finish in {years(otherStrategy.months)} with{' '}
                {money(otherStrategy.totalInterestCents)} of interest (
                {otherStrategy.totalInterestCents >= plan.totalInterestCents
                  ? `${money(otherStrategy.totalInterestCents - plan.totalInterestCents)} more`
                  : `${money(plan.totalInterestCents - otherStrategy.totalInterestCents)} less`}
                ).
              </p>
            )}
          </Card>

          <Card title="What if you put more toward it?">
            <label className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
              An extra $
              <TextInput
                aria-label="Extra each month"
                inputMode="decimal"
                className="!w-28"
                placeholder="500"
                value={extraText}
                onChange={(e) => {
                  setExtraText(e.target.value);
                  payoff.setExtraCents(parseDollarsToCents(e.target.value) ?? 0);
                }}
              />
              a month
            </label>
            {withExtra?.feasible && withExtra.finishes && plan.feasible && plan.finishes && extraCents > 0 && (
              <p role="status" className="mt-2 text-sm text-slate-800">
                Debt-free in <strong className="font-semibold">{withExtra.debtFreeMonth && month(withExtra.debtFreeMonth)}</strong> —{' '}
                {years(Math.max(0, plan.months - withExtra.months))} sooner, and{' '}
                <strong className="font-semibold">{money(Math.max(0, plan.totalInterestCents - withExtra.totalInterestCents))}</strong> less interest.
              </p>
            )}
          </Card>
        </>
      )}

      {payoff.floats.length > 0 && (
        <Card title="Borrowing between paydays">
          {payoff.floats.map((line) => (
            <p key={line.accountId} className="text-sm text-slate-700">
              <strong className="font-medium text-slate-900">{line.name}</strong> shows nothing owed today, but {money(line.borrowedCents)} was drawn
              from it in {line.draws} advances over the last 90 days and repaid around paydays. That is checking running on credit between
              paychecks — it costs interest, and it hides how tight the month really is.
            </p>
          ))}
        </Card>
      )}

      {payoff.lenders.length > 0 && (
        <Card title="Lenders you pay that aren't connected">
          <p className="mb-2 text-sm text-slate-600">
            These are being paid from checking, but the app cannot see what is owed to them, so they are not in the plan above. To include
            one, add that lender in SimpleFIN Bridge and click Sync bank, or import its statement (⋯ › Accounts › Import history).
          </p>
          <ul className="flex flex-col gap-1 text-sm">
            {payoff.lenders.map((lender) => (
              <li key={lender.merchant} className="flex items-baseline justify-between gap-3">
                <span className="text-slate-800">
                  {lender.merchant}
                  <span className="ml-2 text-xs text-slate-500">
                    {lender.count} {lender.count === 1 ? 'payment' : 'payments'}, last {formatFullDate(lender.lastDate)}
                  </span>
                </span>
                <span className="tabular-nums text-slate-900">{money(lender.totalCents)} in 90 days</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {debts.length > 0 && (
        <p className="text-xs text-slate-500">
          Not a debt? Mark it as an account that holds money (you can change it back under Accounts):{' '}
          {debts.map((debt, i) => (
            <span key={debt.accountId}>
              {i > 0 && ' · '}
              <SecondaryButton onClick={() => void payoff.updateTerms(debt.accountId, { kind: 'deposit' })}>{debt.name}</SecondaryButton>
            </span>
          ))}
        </p>
      )}
    </main>
  );
}
