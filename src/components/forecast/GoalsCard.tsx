import { useState } from 'react';
import { useGoals } from '../../hooks/useGoals';
import { formatFullDate } from '../../services/dateUtils';
import { centsToDollarString, parseDollarsToCents } from '../../services/money';
import type { GoalPlan } from '../../types';
import { Bar, Card, INCOME_COLOR } from '../ui/dataDisplay';
import { PrimaryButton, SecondaryButton, SelectInput, TextInput } from '../ui/formControls';
import { useMoney } from '../ui/useMoney';

type Goal = GoalPlan['goals'][number];

function whenLabel(daysAway: number): string {
  if (daysAway === 0) return 'today';
  if (daysAway === 1) return 'tomorrow';
  if (daysAway < 14) return `in ${daysAway} days`;
  if (daysAway < 60) return `in ${Math.round(daysAway / 7)} weeks`;
  return `in ${Math.round(daysAway / 30.4)} months`;
}

interface Draft {
  name: string;
  target: string;
  date: string;
  accountId: number | null;
}

/**
 * Savings goals — an amount needed by a date. Each shows on the calendar on
 * its day and the forecast counts it then; this card says what to put aside
 * each month to get there, and how far along the plan is. Safe to spend
 * holds the money back (services/goals.ts).
 */
export function GoalsCard() {
  const money = useMoney();
  const { loading, error, plan, today, keptIn, save, remove } = useGoals();
  const [editing, setEditing] = useState<{ ruleId?: number; draft: Draft } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const ahead = plan.goals.filter((goal) => !goal.past);
  const title = plan.thisMonthCents > 0 ? `Savings goals — set aside ${money.abs(plan.thisMonthCents)} this month` : 'Savings goals';

  const start = (goal?: Goal) => {
    setProblem(null);
    setEditing({
      ruleId: goal?.ruleId,
      draft: goal
        ? { name: goal.name, target: centsToDollarString(goal.targetCents), date: goal.date, accountId: goal.accountId }
        : { name: '', target: '', date: '', accountId: keptIn[0]?.id ?? null },
    });
  };

  const submit = async () => {
    if (!editing) return;
    const { draft } = editing;
    const targetCents = parseDollarsToCents(draft.target);
    if (!draft.name.trim()) return setProblem('Give it a name, like "Summer trip".');
    if (targetCents === null || targetCents <= 0) return setProblem('Enter how much it takes, like 3000.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) return setProblem('Pick the day the money is needed.');
    if (draft.date <= today) return setProblem('Pick a day after today.');
    if (draft.accountId === null) return setProblem('Pick the account the money is kept in.');
    if (await save({ name: draft.name, targetCents, date: draft.date, accountId: draft.accountId }, editing.ruleId)) setEditing(null);
  };

  return (
    <Card title={title}>
      {loading ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : plan.goals.length === 0 ? (
        <p className="text-sm text-slate-600">
          Something to save for — a trip, a down payment: add it with an amount and a date. It shows on the calendar on that day, the forecast
          counts it then, and this card says what to put aside each month. Safe to spend holds that money back.
        </p>
      ) : (
        <>
          {ahead.length > 0 && (
            <p className="mb-2 text-sm text-slate-600">
              By the plan, {money.abs(plan.asideCents)} of {money.abs(plan.targetCents)} is aside by the end of this month. The app can&apos;t see
              where you keep it, so a month that has begun counts as done — and safe to spend leaves that much alone.
            </p>
          )}
          <ul className="flex flex-col divide-y divide-slate-100">
            {plan.goals.map((goal) => (
              <li key={goal.ruleId} className="flex flex-col gap-1 py-2 text-sm">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="min-w-0 flex-1 font-medium text-slate-800">{goal.name}</span>
                  <span className="text-slate-600">
                    {money.abs(goal.targetCents)} by {formatFullDate(goal.date)}
                    <span className="ml-1 text-xs text-slate-500">{goal.past ? 'the day has come' : whenLabel(goal.daysAway)}</span>
                  </span>
                  <span className="flex gap-1">
                    {!goal.past && (
                      <button type="button" onClick={() => start(goal)} aria-label={`Edit ${goal.name}`} className="rounded px-2 py-0.5 text-xs font-medium text-indigo-600 hover:bg-indigo-50">
                        Edit
                      </button>
                    )}
                    <button type="button" onClick={() => void remove(goal.ruleId)} aria-label={`Remove ${goal.name}`} className="rounded px-2 py-0.5 text-xs font-medium text-rose-600 hover:bg-rose-50">
                      Remove
                    </button>
                  </span>
                </div>
                {!goal.past && (
                  <>
                    <Bar
                      fraction={goal.asideCents / goal.targetCents}
                      color={INCOME_COLOR}
                      label={`${goal.name}: ${money.abs(goal.asideCents)} of ${money.abs(goal.targetCents)} aside by the end of this month`}
                    />
                    <p className="text-xs text-slate-500">
                      {goal.thisMonthCents > 0 ? `${money.abs(goal.thisMonthCents)} this month` : 'Nothing more to set aside'}
                      {goal.monthsLeft > 0 && ` · ${goal.monthsLeft} more ${goal.monthsLeft === 1 ? 'month' : 'months'} after this one`}
                      {` · ${money.abs(goal.asideCents)} of ${money.abs(goal.targetCents)} aside by the end of this month`}
                    </p>
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {editing ? (
        <form
          aria-label={editing.ruleId === undefined ? 'New savings goal' : 'Edit savings goal'}
          className="mt-3 grid grid-cols-1 gap-2 rounded-lg border border-slate-200 p-3 sm:grid-cols-[2fr_1fr_1.2fr_1.5fr]"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <TextInput aria-label="Name" placeholder="e.g. Summer trip" value={editing.draft.name} onChange={(e) => setEditing({ ...editing, draft: { ...editing.draft, name: e.target.value } })} autoFocus />
          <TextInput aria-label="Amount ($)" inputMode="decimal" placeholder="Amount $" value={editing.draft.target} onChange={(e) => setEditing({ ...editing, draft: { ...editing.draft, target: e.target.value } })} />
          <TextInput aria-label="Needed by" type="date" min={today} value={editing.draft.date} onChange={(e) => setEditing({ ...editing, draft: { ...editing.draft, date: e.target.value } })} />
          <SelectInput aria-label="Kept in" value={editing.draft.accountId ?? ''} onChange={(e) => setEditing({ ...editing, draft: { ...editing.draft, accountId: Number(e.target.value) } })}>
            {keptIn.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </SelectInput>
          {(problem ?? error) && (
            <p role="alert" className="text-sm text-rose-600 sm:col-span-4">
              {problem ?? error}
            </p>
          )}
          <div className="flex justify-end gap-2 sm:col-span-4">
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
            Add a goal
          </SecondaryButton>
        </div>
      )}
    </Card>
  );
}
