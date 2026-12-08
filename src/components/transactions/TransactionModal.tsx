import { useState } from 'react';
import type { Account, EnrichedTransaction, ISODate, Occurrence, ParsedDescription } from '../../types';
import { useCategories } from '../../hooks/useCategories';
import { useMutations } from '../../hooks/useMutations';
import { centsToDollarString, parseDollarsToCents } from '../../services/money';
import { isValidISODate } from '../../services/dateUtils';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { Modal } from '../ui/Modal';
import { Field, PrimaryButton, SecondaryButton, SelectInput, TextInput } from '../ui/formControls';

export type TransactionModalMode =
  | { kind: 'add'; date: ISODate }
  | { kind: 'edit'; transaction: EnrichedTransaction; display?: ParsedDescription }
  | { kind: 'editOccurrence'; occurrence: Occurrence };

interface TransactionModalProps {
  mode: TransactionModalMode;
  accounts: Account[];
  defaultAccountId?: number;
  onClose: () => void;
}

/**
 * Add/edit form for a transaction. In 'editOccurrence' mode it edits a
 * single projected occurrence — saving writes an override exception, never
 * mutating the rule or other occurrences.
 */
export function TransactionModal({ mode, accounts, defaultAccountId, onClose }: TransactionModalProps) {
  const mutations = useMutations();
  const categories = useCategories();

  const initial = (() => {
    switch (mode.kind) {
      case 'add':
        return {
          date: mode.date,
          description: '',
          amount: '',
          type: 'debit' as const,
          accountId: defaultAccountId ?? accounts[0]?.id,
          category: '',
        };
      case 'edit':
        return {
          date: mode.transaction.date,
          description: mode.transaction.description,
          amount: centsToDollarString(Math.abs(mode.transaction.amountCents)),
          type: mode.transaction.amountCents >= 0 ? ('credit' as const) : ('debit' as const),
          accountId: mode.transaction.accountId,
          // Show what this transaction counts under in reports, even when that came from the AI.
          category: mode.transaction.category ?? mode.transaction.effectiveCategory ?? '',
        };
      case 'editOccurrence':
        return {
          date: mode.occurrence.date,
          description: mode.occurrence.description,
          amount: centsToDollarString(Math.abs(mode.occurrence.amountCents)),
          type: mode.occurrence.amountCents >= 0 ? ('credit' as const) : ('debit' as const),
          accountId: mode.occurrence.accountId,
          category: mode.occurrence.category ?? '',
        };
    }
  })();

  const [date, setDate] = useState(initial.date);
  const [description, setDescription] = useState(initial.description);
  const [amount, setAmount] = useState(initial.amount);
  const [type, setType] = useState<'debit' | 'credit'>(initial.type);
  const [accountId, setAccountId] = useState<number | undefined>(initial.accountId);
  const [category, setCategory] = useState(initial.category);
  const [error, setError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  /** Set when the shown category is the AI's suggestion rather than the user's own. */
  const suggestion =
    mode.kind === 'edit' && mode.transaction.categoryFromAi
      ? { category: mode.transaction.effectiveCategory, merchant: mode.transaction.merchant }
      : null;

  const title =
    mode.kind === 'add' ? 'Add transaction' : mode.kind === 'edit' ? 'Edit transaction' : 'Edit only this one';

  const save = async () => {
    const amountCentsAbs = parseDollarsToCents(amount);
    if (!isValidISODate(date)) return setError('Enter a valid date.');
    if (!description.trim()) return setError('Enter a description.');
    if (amountCentsAbs === null || amountCentsAbs === 0) return setError('Enter an amount greater than zero.');
    if (accountId === undefined && mode.kind !== 'editOccurrence') return setError('Choose an account.');

    const amountCents = type === 'credit' ? amountCentsAbs : -amountCentsAbs;
    const trimmedCategory = category.trim() || undefined;

    if (mode.kind === 'add') {
      await mutations.addTransaction({
        accountId: accountId!,
        date,
        description: description.trim(),
        amountCents,
        category: trimmedCategory,
      });
    } else if (mode.kind === 'edit') {
      await mutations.editTransaction(mode.transaction.id!, {
        accountId: accountId!,
        date,
        description: description.trim(),
        amountCents,
        category: trimmedCategory,
      });
    } else {
      await mutations.overrideOccurrence(mode.occurrence, {
        date,
        description: description.trim(),
        amountCents,
        category: trimmedCategory,
      });
    }
    onClose();
  };

  if (confirmingDelete && mode.kind === 'edit') {
    return (
      <ConfirmDialog
        title="Delete transaction"
        message={`Delete "${mode.transaction.description}"? This cannot be undone.`}
        confirmLabel="Delete"
        onCancel={() => setConfirmingDelete(false)}
        onConfirm={async () => {
          await mutations.removeTransaction(mode.transaction.id!);
          onClose();
        }}
      />
    );
  }

  return (
    <Modal title={title} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
        className="flex flex-col gap-3"
      >
        {mode.kind === 'editOccurrence' && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
            Changing only this date — the other dates it repeats on stay as they are.
          </p>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date">
            <TextInput type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </Field>
          <Field label="Type">
            <div className="flex overflow-hidden rounded-lg border border-slate-300" role="radiogroup" aria-label="Transaction type">
              {(['debit', 'credit'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  role="radio"
                  aria-checked={type === t}
                  onClick={() => setType(t)}
                  className={`flex-1 px-2 py-1.5 text-sm font-medium ${
                    type === t
                      ? t === 'credit'
                        ? 'bg-emerald-600 text-white'
                        : 'bg-rose-600 text-white'
                      : 'bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {t === 'credit' ? 'Money in' : 'Money out'}
                </button>
              ))}
            </div>
          </Field>
        </div>
        <Field label="Description">
          <TextInput
           
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="e.g. Electric bill"
            autoFocus
          />
          {mode.kind === 'edit' && mode.display && description === mode.transaction.description && (
            <span className="mt-1 block text-xs text-slate-500">
              Shown on the calendar as <strong className="font-medium text-slate-700">{mode.display.title}</strong>
              {[mode.display.detail, mode.display.method, mode.display.location].filter(Boolean).length > 0 &&
                ` — ${[mode.display.detail, mode.display.method, mode.display.location].filter(Boolean).join(' · ')}`}
              . This is the bank's original text; edit it to use your own wording instead.
            </span>
          )}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Amount">
            <TextInput inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
          </Field>
          <Field label="Category (optional)">
            <SelectInput value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">— none —</option>
              {categories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </SelectInput>
            {suggestion && category === suggestion.category && (
              <span className="mt-1 block text-xs text-slate-500">
                The AI put {suggestion.merchant ?? 'this'} in this category; saving makes it yours. Change it here for this one transaction, or use
                Recategorize on the report to change every transaction like it.
              </span>
            )}
          </Field>
        </div>
        {mode.kind !== 'editOccurrence' && (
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
        )}

        {error && <p className="text-sm text-rose-600">{error}</p>}

        <div className="mt-2 flex items-center justify-between">
          {mode.kind === 'edit' ? (
            <button
              type="button"
              onClick={() => setConfirmingDelete(true)}
              className="text-sm font-medium text-rose-600 hover:text-rose-700"
            >
              Delete…
            </button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
            <PrimaryButton type="submit">Save</PrimaryButton>
          </div>
        </div>
      </form>
    </Modal>
  );
}
