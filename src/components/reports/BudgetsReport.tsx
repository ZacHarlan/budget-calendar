import { useState } from 'react';
import type { AlertRunOutcome, Budget, BudgetMonth } from '../../types';
import { useBudgets } from '../../hooks/useBudgets';
import { useCategories } from '../../hooks/useCategories';
import { useAlertFormRules, useEmailAlerts } from '../../hooks/useEmailAlerts';
import { formatMonthYear, formatShortDate } from '../../services/dateUtils';
import { centsToDollarString, parseDollarsToCents } from '../../services/money';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { Bar, Card, SPENDING_COLOR } from '../ui/dataDisplay';
import { useMoney } from '../ui/useMoney';
import { Field, PrimaryButton, SecondaryButton, TextInput } from '../ui/formControls';

const AMBER = '#d97706';
const ROSE = '#e11d48';
const monthName = (month: string) => formatMonthYear(`${month}-01`).split(' ')[0]!;

/**
 * Reports → Budgets: a monthly limit for one kind of spending (weekday
 * lunches, say), how this month is going, every purchase that counted, and
 * the months before. Each budget can have its own email, sent to whoever it
 * is for (the connected address until someone else is added).
 */
export function BudgetsReport() {
  const { loading, error, budgets, nearLimit, save, remove, sendTest } = useBudgets();
  const [editing, setEditing] = useState<Budget | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Budget | null>(null);

  if (deleting) {
    return (
      <ConfirmDialog
        title="Delete budget"
        message={`Delete the "${deleting.name}" budget? Its email stops too. No transactions are changed.`}
        confirmLabel="Delete budget"
        onCancel={() => setDeleting(null)}
        onConfirm={async () => {
          await remove(deleting.id);
          setDeleting(null);
        }}
      />
    );
  }

  if (editing) {
    return (
      <BudgetForm
        initial={editing === 'new' ? undefined : editing}
        onCancel={() => setEditing(null)}
        onSave={async (budget) => {
          await save(budget);
          setEditing(null);
        }}
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="mr-auto min-w-0">
          <h1 className="text-base font-semibold text-slate-900">Budgets</h1>
          <p className="text-xs text-slate-500">
            A monthly limit for one kind of spending, counted from your transactions as they arrive. A shared card can't say who paid, so a budget
            is described by what the purchases look like: categories, stores, weekdays, the most one purchase can be.
          </p>
        </div>
        <PrimaryButton onClick={() => setEditing('new')}>New budget</PrimaryButton>
      </div>
      {error && (
        <p role="alert" className="text-sm text-rose-600">
          {error}
        </p>
      )}
      {loading ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : budgets.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-300 bg-white py-8 text-center text-sm text-slate-500">No budgets yet.</p>
      ) : (
        budgets.map(({ budget, months }) => (
          <BudgetCard key={budget.id} budget={budget} months={months} nearLimit={nearLimit} onEdit={() => setEditing(budget)} onDelete={() => setDeleting(budget)} onSendTest={() => sendTest(budget.id)} />
        ))
      )}
    </div>
  );
}

function ruleSummary(budget: Budget, money: ReturnType<typeof useMoney>): string {
  const { rule } = budget;
  return [
    rule.categories.length > 0 ? rule.categories.join(', ') : null,
    rule.stores?.length ? `at ${rule.stores.join(', ')}` : null,
    rule.weekdaysOnly ? 'weekdays only' : null,
    rule.maxPerPurchaseCents !== undefined ? `up to ${money.abs(rule.maxPerPurchaseCents)} a purchase` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

function BudgetCard({
  budget,
  months,
  nearLimit,
  onEdit,
  onDelete,
  onSendTest,
}: {
  budget: Budget;
  months: BudgetMonth[];
  nearLimit: number;
  onEdit: () => void;
  onDelete: () => void;
  onSendTest: () => Promise<AlertRunOutcome>;
}) {
  const money = useMoney();
  const { status: alertStatus } = useEmailAlerts();
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const current = months.at(-1)!;
  const past = months.slice(0, -1).reverse();
  const left = current.limitCents - current.spentCents;
  const fraction = current.limitCents > 0 ? current.spentCents / current.limitCents : 0;
  const color = fraction > 1 ? ROSE : fraction >= nearLimit ? AMBER : SPENDING_COLOR;
  const recipients = budget.email?.recipients?.length ? budget.email.recipients.join(', ') : (alertStatus?.gmail.address ?? 'the connected Gmail address');

  return (
    <Card title={budget.name}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-sm text-slate-700">
            <span className="text-2xl font-semibold tabular-nums text-slate-900">{money.abs(current.spentCents)}</span> of{' '}
            {money.abs(current.limitCents)} spent in {monthName(current.month)}
          </p>
          <div className="flex gap-1">
            <button type="button" onClick={onEdit} className="rounded px-2 py-1 text-xs font-medium text-indigo-600 hover:bg-indigo-50">
              Edit
            </button>
            <button type="button" onClick={onDelete} className="rounded px-2 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50">
              Delete
            </button>
          </div>
        </div>
        <Bar fraction={Math.min(1, fraction)} color={color} label={`${Math.round(fraction * 100)}% of the budget used`} />
        <p className="text-xs text-slate-600">
          {left >= 0 ? `${money.abs(left)} left` : `Over by ${money.abs(-left)}`}
          {current.daysLeft > 0 && ` · ${current.daysLeft} ${budget.rule.weekdaysOnly ? 'weekdays' : 'days'} to go`}
          {current.projectedCents !== undefined && ` · on pace for ${money.abs(current.projectedCents)}`}
        </p>
        <p className="text-xs text-slate-500">Counts: {ruleSummary(budget, money)}</p>

        <section aria-label="This month's purchases">
          <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">
            This month ({current.purchases.length})
          </h3>
          {current.purchases.length === 0 ? (
            <p className="text-sm text-slate-500">Nothing yet.</p>
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {current.purchases.map((purchase, i) => (
                <li key={purchase.id ?? i} className="flex justify-between gap-3 py-1">
                  <span className="text-slate-500">{formatShortDate(purchase.date)}</span>
                  <span className="min-w-0 flex-1 truncate text-slate-800">{purchase.name}</span>
                  <span className="tabular-nums text-slate-900">{money.cents(purchase.amountCents)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label="Past months">
          <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Past months</h3>
          <div className="relative overflow-x-auto">
          <table className="w-full text-sm">
            <tbody>
              {past.map((month) => (
                <tr key={month.month} className="border-b border-slate-100">
                  <td className="py-1 text-slate-600">{formatMonthYear(`${month.month}-01`)}</td>
                  <td className="py-1 text-right tabular-nums">{money.abs(month.spentCents)}</td>
                  <td className={`py-1 pl-3 text-right text-xs ${month.spentCents > month.limitCents ? 'text-rose-600' : 'text-emerald-700'}`}>
                    {month.spentCents > month.limitCents ? `over by ${money.abs(month.spentCents - month.limitCents)}` : 'within budget'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </section>

        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-xs text-slate-600">
          <span className="mr-auto">
            {budget.email?.enabled
              ? `Email on — to ${recipients}: Mondays, at ${Math.round(nearLimit * 100)}%, and if it goes over.`
              : 'Email off.'}
          </span>
          <SecondaryButton
            disabled={sending}
            onClick={async () => {
              setSending(true);
              setSent(null);
              try {
                const outcome = await onSendTest();
                setSent(outcome.ran && outcome.status === 'sent' ? `Sent to ${recipients}.` : (outcome.ran && outcome.message) || 'The email could not be sent.');
              } catch (caught) {
                setSent(caught instanceof Error ? caught.message : 'The email could not be sent.');
              } finally {
                setSending(false);
              }
            }}
          >
            {sending ? 'Sending…' : 'Send email now'}
          </SecondaryButton>
          {sent && (
            <span role="status" className="w-full text-right">
              {sent}
            </span>
          )}
        </div>
      </div>
    </Card>
  );
}

function BudgetForm({ initial, onCancel, onSave }: { initial?: Budget; onCancel: () => void; onSave: (budget: Omit<Budget, 'id'> & { id?: string }) => Promise<void> }) {
  const categories = useCategories();
  const { readRecipients } = useAlertFormRules();
  const [name, setName] = useState(initial?.name ?? '');
  const [limit, setLimit] = useState(initial ? centsToDollarString(initial.monthlyLimitCents) : '');
  const [chosen, setChosen] = useState<string[]>(initial?.rule.categories ?? []);
  const [stores, setStores] = useState(initial?.rule.stores?.join(', ') ?? '');
  const [weekdaysOnly, setWeekdaysOnly] = useState(initial?.rule.weekdaysOnly ?? false);
  const [maxPer, setMaxPer] = useState(initial?.rule.maxPerPurchaseCents !== undefined ? centsToDollarString(initial.rule.maxPerPurchaseCents) : '');
  const [emailOn, setEmailOn] = useState(initial?.email?.enabled ?? false);
  const [recipients, setRecipients] = useState(initial?.email?.recipients?.join(', ') ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    const limitCents = parseDollarsToCents(limit);
    if (!name.trim()) return setProblem('Give the budget a name.');
    if (limitCents === null || limitCents <= 0) return setProblem('Enter the monthly limit in dollars.');
    const maxCents = maxPer.trim() ? parseDollarsToCents(maxPer) : undefined;
    if (maxCents === null || (maxCents !== undefined && maxCents <= 0)) return setProblem('Enter the most one purchase can be in dollars, or leave it empty.');
    const storeList = stores.split(',').map((store) => store.trim()).filter(Boolean);
    if (chosen.length === 0 && storeList.length === 0) return setProblem('Pick at least one category or store.');
    const to = readRecipients(recipients);
    if ('problem' in to) return setProblem(to.problem);
    setProblem(null);
    setSaving(true);
    try {
      await onSave({
        ...(initial && { id: initial.id }),
        name: name.trim(),
        monthlyLimitCents: limitCents,
        rule: {
          categories: chosen,
          ...(storeList.length > 0 && { stores: storeList }),
          ...(weekdaysOnly && { weekdaysOnly: true }),
          ...(maxCents !== undefined && { maxPerPurchaseCents: maxCents }),
        },
        email: { enabled: emailOn, ...(to.recipients.length > 0 && { recipients: to.recipients }) },
      });
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : 'That could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      aria-label={initial ? 'Edit budget' : 'New budget'}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4"
    >
      <h1 className="text-base font-semibold text-slate-900">{initial ? `Edit ${initial.name}` : 'New budget'}</h1>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Name">
          <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Weekday lunches" />
        </Field>
        <Field label="Monthly limit ($)">
          <TextInput inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} />
        </Field>
      </div>
      <fieldset>
        <legend className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Categories</legend>
        <div className="grid grid-cols-2 gap-1 sm:grid-cols-3">
          {categories.map((category) => (
            <label key={category} className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={chosen.includes(category)}
                onChange={(e) => setChosen((current) => (e.target.checked ? [...current, category] : current.filter((other) => other !== category)))}
              />
              {category}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Only these stores (optional, comma-separated)">
          <TextInput value={stores} onChange={(e) => setStores(e.target.value)} placeholder="e.g. Corner Deli, Bagel Barn" />
        </Field>
        <Field label="Most one purchase can be ($, optional)">
          <TextInput inputMode="decimal" value={maxPer} onChange={(e) => setMaxPer(e.target.value)} />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={weekdaysOnly} onChange={(e) => setWeekdaysOnly(e.target.checked)} />
        Weekdays only (Monday to Friday)
      </label>
      <fieldset className="flex flex-col gap-2 border-t border-slate-100 pt-3">
        <legend className="sr-only">Budget email</legend>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={emailOn} onChange={(e) => setEmailOn(e.target.checked)} />
          Email this budget: Mondays, at 80%, and if it goes over
        </label>
        <Field label="Send to (empty = the connected Gmail address)">
          <TextInput value={recipients} onChange={(e) => setRecipients(e.target.value)} placeholder="name@example.com" disabled={!emailOn} />
        </Field>
      </fieldset>
      {problem && (
        <p role="alert" className="text-sm text-rose-600">
          {problem}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <SecondaryButton onClick={onCancel}>Cancel</SecondaryButton>
        <PrimaryButton type="submit" disabled={saving}>
          {saving ? 'Saving…' : 'Save budget'}
        </PrimaryButton>
      </div>
    </form>
  );
}
