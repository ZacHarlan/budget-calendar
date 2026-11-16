import { useState } from 'react';
import type { Account, Frequency, RecurringRule, Weekday } from '../../types';
import { useCategories } from '../../hooks/useCategories';
import { useMutations } from '../../hooks/useMutations';
import { isValidISODate, todayISO } from '../../services/dateUtils';
import { centsToDollarString, parseDollarsToCents } from '../../services/money';
import { Modal } from '../ui/Modal';
import { Field, PrimaryButton, SecondaryButton, SelectInput, TextInput } from '../ui/formControls';

const WEEKDAYS: { value: Weekday; label: string }[] = [
  { value: 0, label: 'Sunday' },
  { value: 1, label: 'Monday' },
  { value: 2, label: 'Tuesday' },
  { value: 3, label: 'Wednesday' },
  { value: 4, label: 'Thursday' },
  { value: 5, label: 'Friday' },
  { value: 6, label: 'Saturday' },
];

const NTH_OPTIONS = [
  { value: '1', label: 'First' },
  { value: '2', label: 'Second' },
  { value: '3', label: 'Third' },
  { value: '4', label: 'Fourth' },
  { value: 'last', label: 'Last' },
] as const;

type FrequencyKind = Frequency['kind'];

interface RecurringRuleFormProps {
  accounts: Account[];
  /** When set, the form edits this rule ("entire series"). */
  existingRule?: RecurringRule;
  defaultAccountId?: number;
  onClose: () => void;
}

export function RecurringRuleForm({ accounts, existingRule, defaultAccountId, onClose }: RecurringRuleFormProps) {
  const mutations = useMutations();
  const categories = useCategories();
  const freq = existingRule?.frequency;

  const [description, setDescription] = useState(existingRule?.description ?? '');
  const [amount, setAmount] = useState(
    existingRule ? centsToDollarString(Math.abs(existingRule.amountCents)) : '',
  );
  const [type, setType] = useState<'debit' | 'credit'>(
    existingRule && existingRule.amountCents >= 0 ? 'credit' : 'debit',
  );
  const [accountId, setAccountId] = useState<number | undefined>(
    existingRule?.accountId ?? defaultAccountId ?? accounts[0]?.id,
  );
  const [category, setCategory] = useState(existingRule?.category ?? '');
  // The rule's own category stays on offer even when it is not on the list, so it shows — and can be cleared.
  const ownCategory = existingRule?.category;
  const categoryChoices = ownCategory && !categories.includes(ownCategory) ? [ownCategory, ...categories] : categories;
  const [kind, setKind] = useState<FrequencyKind>(freq?.kind ?? 'monthlyDay');
  const [intervalWeeks, setIntervalWeeks] = useState<'1' | '2'>(
    freq?.kind === 'weekly' && freq.intervalWeeks === 2 ? '2' : '1',
  );
  const [semiDay1, setSemiDay1] = useState(freq?.kind === 'semimonthly' ? String(freq.days[0]) : '1');
  const [semiDay2, setSemiDay2] = useState(freq?.kind === 'semimonthly' ? String(freq.days[1]) : '15');
  const [monthDay, setMonthDay] = useState(freq?.kind === 'monthlyDay' || freq?.kind === 'everyNMonths' ? String(freq.day) : '1');
  const [everyMonths, setEveryMonths] = useState<string>(freq?.kind === 'everyNMonths' ? String(freq.months) : '3');
  const [nth, setNth] = useState<string>(freq?.kind === 'monthlyNthWeekday' ? String(freq.nth) : '1');
  const [weekday, setWeekday] = useState<string>(freq?.kind === 'monthlyNthWeekday' ? String(freq.weekday) : '5');
  const [startDate, setStartDate] = useState(existingRule?.startDate ?? todayISO());
  const [endDate, setEndDate] = useState(existingRule?.endDate ?? '');
  const [error, setError] = useState<string | null>(null);

  const buildFrequency = (): Frequency | string => {
    switch (kind) {
      case 'weekly':
        return { kind: 'weekly', intervalWeeks: intervalWeeks === '2' ? 2 : 1 };
      case 'semimonthly': {
        const d1 = Number(semiDay1);
        const d2 = Number(semiDay2);
        if (!d1 || !d2 || d1 < 1 || d1 > 31 || d2 < 1 || d2 > 31) return 'Semi-monthly days must be between 1 and 31.';
        if (d1 === d2) return 'Choose two different days of the month.';
        return { kind: 'semimonthly', days: [d1, d2] as [number, number] };
      }
      case 'monthlyDay': {
        const day = Number(monthDay);
        if (!day || day < 1 || day > 31) return 'Day of month must be between 1 and 31.';
        return { kind: 'monthlyDay', day };
      }
      case 'monthlyNthWeekday':
        return {
          kind: 'monthlyNthWeekday',
          nth: nth === 'last' ? 'last' : (Number(nth) as 1 | 2 | 3 | 4),
          weekday: Number(weekday) as Weekday,
        };
      case 'everyNMonths': {
        const day = Number(monthDay);
        if (!day || day < 1 || day > 31) return 'Day of month must be between 1 and 31.';
        return { kind: 'everyNMonths', months: Number(everyMonths) as 2 | 3 | 6 | 12, day };
      }
    }
  };

  const save = async () => {
    const amountCentsAbs = parseDollarsToCents(amount);
    if (!description.trim()) return setError('Enter a description.');
    if (amountCentsAbs === null || amountCentsAbs === 0) return setError('Enter an amount greater than zero.');
    if (accountId === undefined) return setError('Choose an account.');
    if (!isValidISODate(startDate)) return setError('Enter a valid start date.');
    if (endDate && (!isValidISODate(endDate) || endDate < startDate))
      return setError('End date must be a valid date on or after the start date.');

    const frequency = buildFrequency();
    if (typeof frequency === 'string') return setError(frequency);

    const rule = {
      accountId,
      description: description.trim(),
      amountCents: type === 'credit' ? amountCentsAbs : -amountCentsAbs,
      category: category.trim() || undefined,
      frequency,
      startDate,
      endDate: endDate || undefined,
    };

    if (existingRule?.id !== undefined) await mutations.editRule(existingRule.id, rule);
    else await mutations.addRule(rule);
    onClose();
  };

  const dayInput = (value: string, onChange: (v: string) => void, label: string) => (
    <Field label={label}>
      <TextInput type="number" min={1} max={31} value={value} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );

  return (
    <Modal title={existingRule ? 'Edit recurring series' : 'New recurring transaction'} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
        className="flex flex-col gap-3"
      >
        <Field label="Description">
          <TextInput value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Paycheck" autoFocus />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Amount">
            <TextInput inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
          </Field>
          <Field label="Type">
            <SelectInput value={type} onChange={(e) => setType(e.target.value as 'debit' | 'credit')}>
              <option value="debit">Debit (money out)</option>
              <option value="credit">Credit (money in)</option>
            </SelectInput>
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Account">
            <SelectInput value={accountId ?? ''} onChange={(e) => setAccountId(Number(e.target.value))}>
              <option value="" disabled>
                Choose account…
              </option>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </SelectInput>
          </Field>
          <Field label="Category (optional)">
            <SelectInput value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">— none —</option>
              {categoryChoices.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </SelectInput>
          </Field>
        </div>

        <Field label="Frequency">
          <SelectInput value={kind} onChange={(e) => setKind(e.target.value as FrequencyKind)}>
            <option value="weekly">Weekly / every 2 weeks</option>
            <option value="semimonthly">Semi-monthly (two days each month)</option>
            <option value="monthlyDay">Monthly on day N</option>
            <option value="monthlyNthWeekday">Monthly on the Nth weekday</option>
            <option value="everyNMonths">Quarterly, twice a year, or yearly</option>
          </SelectInput>
        </Field>

        {kind === 'weekly' && (
          <Field label="Repeat every">
            <SelectInput value={intervalWeeks} onChange={(e) => setIntervalWeeks(e.target.value as '1' | '2')}>
              <option value="1">Week (on the start date's weekday)</option>
              <option value="2">2 weeks (on the start date's weekday)</option>
            </SelectInput>
          </Field>
        )}
        {kind === 'semimonthly' && (
          <div className="grid grid-cols-2 gap-3">
            {dayInput(semiDay1, setSemiDay1, 'First day')}
            {dayInput(semiDay2, setSemiDay2, 'Second day')}
          </div>
        )}
        {kind === 'monthlyDay' && (
          <div>
            {dayInput(monthDay, setMonthDay, 'Day of month')}
            <p className="mt-1 text-xs text-slate-500">Months with fewer days use their last day (e.g. 31 → Apr 30).</p>
          </div>
        )}
        {kind === 'everyNMonths' && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Repeat every">
              <SelectInput value={everyMonths} onChange={(e) => setEveryMonths(e.target.value)}>
                <option value="2">2 months</option>
                <option value="3">3 months (quarterly)</option>
                <option value="6">6 months</option>
                <option value="12">12 months (yearly)</option>
              </SelectInput>
            </Field>
            <div>
              {dayInput(monthDay, setMonthDay, 'Day of month')}
              <p className="mt-1 text-xs text-slate-500">Counted from the start date's month.</p>
            </div>
          </div>
        )}
        {kind === 'monthlyNthWeekday' && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Which">
              <SelectInput value={nth} onChange={(e) => setNth(e.target.value)}>
                {NTH_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </SelectInput>
            </Field>
            <Field label="Weekday">
              <SelectInput value={weekday} onChange={(e) => setWeekday(e.target.value)}>
                {WEEKDAYS.map((w) => (
                  <option key={w.value} value={w.value}>
                    {w.label}
                  </option>
                ))}
              </SelectInput>
            </Field>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <Field label="Start date">
            <TextInput type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} required />
          </Field>
          <Field label="End date (optional)">
            <TextInput type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
          </Field>
        </div>

        {error && <p className="text-sm text-rose-600">{error}</p>}

        <div className="mt-2 flex justify-end gap-2">
          <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
          <PrimaryButton type="submit">{existingRule ? 'Save series' : 'Create'}</PrimaryButton>
        </div>
      </form>
    </Modal>
  );
}
