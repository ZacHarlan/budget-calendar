import { useState } from 'react';
import { formatFullDate } from '../../services/dateUtils';
import type { Account, Frequency, RecurringRule } from '../../types';
import { useMutations } from '../../hooks/useMutations';
import { useRecurringRules } from '../../hooks/useRecurringRules';
import { useMoney } from '../ui/useMoney';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { Modal } from '../ui/Modal';
import { PrimaryButton } from '../ui/formControls';

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ORDINALS = { 1: 'first', 2: 'second', 3: 'third', 4: 'fourth', last: 'last' } as const;
const EVERY_N_MONTHS = { 2: 'Every 2 months', 3: 'Quarterly', 6: 'Twice a year', 12: 'Yearly' } as const;

function frequencyLabel(frequency: Frequency): string {
  switch (frequency.kind) {
    case 'weekly':
      return frequency.intervalWeeks === 2 ? 'Every 2 weeks' : 'Weekly';
    case 'semimonthly':
      return `Semi-monthly (day ${frequency.days[0]} & ${frequency.days[1]})`;
    case 'monthlyDay':
      return `Monthly on day ${frequency.day}`;
    case 'monthlyNthWeekday':
      return `Monthly on the ${ORDINALS[frequency.nth]} ${WEEKDAY_NAMES[frequency.weekday]}`;
    case 'everyNMonths':
      return `${EVERY_N_MONTHS[frequency.months]} on day ${frequency.day}`;
  }
}

interface RecurringManagerProps {
  accounts: Account[];
  onEditRule: (rule: RecurringRule) => void;
  onNewRule: () => void;
  onClose: () => void;
}

/** Lists all recurring series with edit / delete-series actions. */
export function RecurringManager({ accounts, onEditRule, onNewRule, onClose }: RecurringManagerProps) {
  const money = useMoney();
  const { rules: allRules, loading } = useRecurringRules();
  // Birthdays, anniversaries and savings goals are managed on the Forecast tab's own cards.
  const rules = allRules.filter((rule) => rule.purpose === undefined);
  const occasionCount = allRules.filter((rule) => rule.purpose === 'occasion').length;
  const goalCount = allRules.filter((rule) => rule.purpose === 'goal').length;
  const mutations = useMutations();
  const [deleting, setDeleting] = useState<RecurringRule | null>(null);

  const accountName = (id: number) => accounts.find((a) => a.id === id)?.name ?? 'Unknown account';

  if (deleting) {
    return (
      <ConfirmDialog
        title="Delete entire series"
        message={`Delete "${deleting.description}" and all of its projected occurrences? This cannot be undone.`}
        confirmLabel="Delete series"
        onCancel={() => setDeleting(null)}
        onConfirm={async () => {
          await mutations.removeRule(deleting.id!);
          setDeleting(null);
        }}
      />
    );
  }

  return (
    <Modal title="Recurring transactions" onClose={onClose}>
      {loading ? (
        <p className="py-6 text-center text-sm text-slate-500">Loading…</p>
      ) : rules.length === 0 ? (
        <p className="py-6 text-center text-sm text-slate-500">
          No recurring transactions yet. Create one for paydays, rent, or bills.
        </p>
      ) : (
        <ul className="flex max-h-96 flex-col gap-2 overflow-y-auto">
          {rules.map((rule) => (
            <li key={rule.id} className="flex items-center gap-3 rounded-lg border border-slate-200 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-slate-800">{rule.description}</p>
                <p className="text-xs text-slate-500">
                  {frequencyLabel(rule.frequency)} · {accountName(rule.accountId)} · from {formatFullDate(rule.startDate)}
                  {rule.endDate ? ` to ${formatFullDate(rule.endDate)}` : ''}
                </p>
              </div>
              <span className={`text-sm font-semibold tabular-nums ${rule.amountCents >= 0 ? 'text-emerald-700' : 'text-rose-600'}`}>
                {money.cents(rule.amountCents)}
              </span>
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => onEditRule(rule)}
                  className="rounded px-2 py-1 text-xs font-medium text-indigo-600 hover:bg-indigo-50"
                >
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() => setDeleting(rule)}
                  className="rounded px-2 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50"
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex items-center justify-end gap-3">
        {(occasionCount > 0 || goalCount > 0) && (
          <p className="mr-auto text-xs text-slate-500">
            {occasionCount > 0 && `Birthdays and anniversaries (${occasionCount}) are on the Forecast tab, under Occasions. `}
            {goalCount > 0 && `Savings goals (${goalCount}) are on the Forecast tab, under Savings goals.`}
          </p>
        )}
        <PrimaryButton onClick={onNewRule}>New recurring transaction</PrimaryButton>
      </div>
    </Modal>
  );
}
