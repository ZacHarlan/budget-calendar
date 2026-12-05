import { useState } from 'react';
import { type OccasionRow, useOccasions } from '../../hooks/useOccasions';
import { formatMonthYear } from '../../services/dateUtils';
import { centsToDollarString, parseDollarsToCents } from '../../services/money';
import { Card } from '../ui/dataDisplay';
import { useMoney } from '../ui/useMoney';
import { PrimaryButton, SecondaryButton, SelectInput, TextInput } from '../ui/formControls';

/** "2026-10" → "October 2026" */
const monthName = (month: string) => formatMonthYear(`${month}-01`);

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function whenLabel(daysAway: number | undefined): string {
  if (daysAway === undefined) return '';
  if (daysAway === 0) return 'today';
  if (daysAway === 1) return 'tomorrow';
  if (daysAway < 14) return `in ${daysAway} days`;
  if (daysAway < 60) return `in ${Math.round(daysAway / 7)} weeks`;
  return `in ${Math.round(daysAway / 30.4)} months`;
}

interface Draft {
  name: string;
  month: number;
  day: number;
  budget: string;
  accountId: number | null;
}

/**
 * Birthdays and anniversaries, each with a budget. They show on the calendar
 * on their day and the forecast counts them; this card lists them and says
 * when to set their money aside: the month before each, spread earlier when
 * several fall close together (services/occasions.ts).
 */
export function OccasionsCard() {
  const money = useMoney();
  const { loading, error, occasions, plan, spendFrom, save, remove } = useOccasions();
  const [editing, setEditing] = useState<{ ruleId?: number; draft: Draft } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const next = plan.schedule[0];
  const title =
    plan.thisMonthCents > 0
      ? `Occasions — set aside ${money.abs(plan.thisMonthCents)} this month`
      : next
        ? `Occasions — next set-aside: ${money.abs(next.cents)} in ${monthName(next.month)}`
        : 'Occasions';
  const start = (row?: OccasionRow) => {
    setProblem(null);
    setEditing({
      ruleId: row?.ruleId,
      draft: row
        ? { name: row.name, month: row.month, day: row.day, budget: centsToDollarString(row.budgetCents), accountId: row.accountId }
        : { name: '', month: 1, day: 1, budget: '', accountId: spendFrom[0]?.id ?? null },
    });
  };

  const submit = async () => {
    if (!editing) return;
    const { draft } = editing;
    const budgetCents = parseDollarsToCents(draft.budget);
    if (!draft.name.trim()) return setProblem('Give it a name, like "Grandma\'s birthday".');
    if (budgetCents === null || budgetCents <= 0) return setProblem('Enter a budget, like 300.');
    if (draft.accountId === null) return setProblem('Pick the account it is spent from.');
    if (await save({ name: draft.name, month: draft.month, day: draft.day, budgetCents, accountId: draft.accountId }, editing.ruleId)) setEditing(null);
  };

  return (
    <Card title={title}>
      {loading ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : occasions.length === 0 ? (
        <p className="text-sm text-slate-600">
          Birthdays, anniversaries: add each with a budget. It shows on the calendar on its day, the forecast counts it, and this card says
          when to set the money aside: the month before, or earlier when several fall close together.
        </p>
      ) : (
        <>
          <p className="mb-2 text-sm text-slate-600">
            {money.abs(plan.annualCents)} a year across {occasions.length} {occasions.length === 1 ? 'occasion' : 'occasions'}. Each one&apos;s
            money goes aside in the month before it — or earlier, when several fall close together, so no month carries more than it has
            to.
          </p>
          <ul aria-label="When to set money aside" className="mb-3 flex flex-wrap gap-2 text-xs">
            {plan.schedule.map((entry) => (
              <li key={entry.month} title={entry.names.join(', ')} className="rounded-full bg-slate-100 px-2.5 py-1 text-slate-700">
                {monthName(entry.month)}: <span className="font-medium tabular-nums">{money.abs(entry.cents)}</span>
                <span className="text-slate-500"> — {entry.names.join(', ')}</span>
              </li>
            ))}
          </ul>
          <ul className="flex flex-col divide-y divide-slate-100">
            {occasions.map((row) => (
              <li key={row.ruleId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                <span className="min-w-0 flex-1 font-medium text-slate-800">{row.name}</span>
                <span className="text-slate-600">
                  {MONTHS[row.month - 1]} {row.day}
                  <span className="ml-1 text-xs text-slate-400">
                    {whenLabel(row.daysAway)}
                    {row.fundMonth ? ` · ${row.saved ? 'saved' : 'set aside'} in ${monthName(row.fundMonth)}` : ''}
                  </span>
                </span>
                <span className="w-20 text-right tabular-nums text-slate-800">{money.abs(row.budgetCents)}</span>
                <span className="flex gap-1">
                  <button type="button" onClick={() => start(row)} aria-label={`Edit ${row.name}`} className="rounded px-2 py-0.5 text-xs font-medium text-indigo-600 hover:bg-indigo-50">
                    Edit
                  </button>
                  <button type="button" onClick={() => void remove(row.ruleId)} aria-label={`Remove ${row.name}`} className="rounded px-2 py-0.5 text-xs font-medium text-rose-600 hover:bg-rose-50">
                    Remove
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      {editing ? (
        <form
          aria-label={editing.ruleId === undefined ? 'New occasion' : 'Edit occasion'}
          className="mt-3 grid grid-cols-1 gap-2 rounded-lg border border-slate-200 p-3 sm:grid-cols-[2fr_1.2fr_0.8fr_1fr_1.5fr]"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <TextInput aria-label="Name" placeholder="e.g. Grandma's birthday" value={editing.draft.name} onChange={(e) => setEditing({ ...editing, draft: { ...editing.draft, name: e.target.value } })} autoFocus />
          <SelectInput aria-label="Month" value={editing.draft.month} onChange={(e) => setEditing({ ...editing, draft: { ...editing.draft, month: Number(e.target.value) } })}>
            {MONTHS.map((name, i) => (
              <option key={name} value={i + 1}>
                {name}
              </option>
            ))}
          </SelectInput>
          <SelectInput aria-label="Day" value={editing.draft.day} onChange={(e) => setEditing({ ...editing, draft: { ...editing.draft, day: Number(e.target.value) } })}>
            {Array.from({ length: 31 }, (_, i) => (
              <option key={i + 1} value={i + 1}>
                {i + 1}
              </option>
            ))}
          </SelectInput>
          <TextInput aria-label="Budget ($)" inputMode="decimal" placeholder="Budget $" value={editing.draft.budget} onChange={(e) => setEditing({ ...editing, draft: { ...editing.draft, budget: e.target.value } })} />
          <SelectInput
            aria-label="Spent from"
            value={editing.draft.accountId ?? ''}
            onChange={(e) => setEditing({ ...editing, draft: { ...editing.draft, accountId: Number(e.target.value) } })}
          >
            {spendFrom.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </SelectInput>
          {(problem ?? error) && (
            <p role="alert" className="text-sm text-rose-600 sm:col-span-5">
              {problem ?? error}
            </p>
          )}
          <div className="flex justify-end gap-2 sm:col-span-5">
            <SecondaryButton onClick={() => setEditing(null)}>Cancel</SecondaryButton>
            <PrimaryButton type="submit">{editing.ruleId === undefined ? 'Add' : 'Save'}</PrimaryButton>
          </div>
        </form>
      ) : (
        <div className="mt-3 flex items-center justify-between gap-2">
          {error && (
            <p role="alert" className="text-sm text-rose-600">
              {error}
            </p>
          )}
          <SecondaryButton onClick={() => start()} className="ml-auto">
            Add an occasion
          </SecondaryButton>
        </div>
      )}
    </Card>
  );
}
