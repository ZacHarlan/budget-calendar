import { useState } from 'react';
import type { Account, AccountKind } from '../../types';
import { isValidISODate } from '../../services/dateUtils';
import { centsToDollarString, parseSignedDollarsToCents } from '../../services/money';
import { Field, PrimaryButton, SecondaryButton, SelectInput, TextInput } from '../ui/formControls';

interface AccountFormValues {
  name: string;
  /** Only for an account the bank does not keep: a synced one's balance is the bank's, re-set every sync. */
  startingBalanceCents?: number;
  startingBalanceDate?: string;
  /**
   * Chosen by the user, null to let the account's balance history decide
   * (re-checked every sync) — or undefined when the Type was not touched, so
   * saving a rename never changes what the account is.
   */
  kind?: AccountKind | null;
}

type KindChoice = 'auto' | AccountKind;

interface AccountFormProps {
  account: Account;
  onSubmit: (values: AccountFormValues) => Promise<void>;
  onCancel: () => void;
}

/**
 * Edits an account: its name and what kind it is. The starting balance and
 * as-of date are editable only for an account not linked to the bank (from
 * before bank sync) — for a linked one they are the bank's, and the next sync
 * would put them back.
 */
export function AccountForm({ account, onSubmit, onCancel }: AccountFormProps) {
  const fromBank = Boolean(account.simplefinId);
  const [name, setName] = useState(account.name);
  const [balance, setBalance] = useState(centsToDollarString(account.startingBalanceCents));
  const [asOfDate, setAsOfDate] = useState(account.startingBalanceDate);
  const initialKind: KindChoice = account.kindSource === 'user' && account.kind ? account.kind : 'auto';
  const [kind, setKind] = useState<KindChoice>(initialKind);
  const [error, setError] = useState<string | null>(null);
  // What "automatic" means right now, from the balance on screen.
  const balanceNow = parseSignedDollarsToCents(balance);
  const detected = balanceNow !== null && balanceNow < 0 ? 'owed' : 'holds money';

  const save = async () => {
    if (!name.trim()) return setError('Enter an account name.');
    const kindChange = kind !== initialKind && { kind: kind === 'auto' ? null : kind };
    if (fromBank) return onSubmit({ name: name.trim(), ...kindChange });
    const balanceCents = parseSignedDollarsToCents(balance);
    if (balanceCents === null) return setError('Enter a valid starting balance (e.g. 1250.00 or -45.10).');
    if (!isValidISODate(asOfDate)) return setError('Enter a valid as-of date.');
    await onSubmit({ name: name.trim(), startingBalanceCents: balanceCents, startingBalanceDate: asOfDate, ...kindChange });
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      className="flex flex-col gap-3"
    >
      <Field label="Account name">
        <TextInput value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      {fromBank ? (
        <p className="text-xs text-slate-500">The balance comes from your bank and is updated every sync.</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Starting balance ($)">
              <TextInput inputMode="decimal" value={balance} onChange={(e) => setBalance(e.target.value)} />
            </Field>
            <Field label="Balance as of">
              <TextInput type="date" value={asOfDate} onChange={(e) => setAsOfDate(e.target.value)} />
            </Field>
          </div>
          <p className="text-xs text-slate-500">
            The running balance is anchored here: transactions on or before the as-of date are treated as already
            included in the starting balance.
          </p>
        </>
      )}
      <Field label="Type">
        <SelectInput value={kind} onChange={(e) => setKind(e.target.value as KindChoice)}>
          <option value="auto">Follow the balance (now: {detected})</option>
          <option value="deposit">Holds money — checking, savings</option>
          <option value="debt">Owed — a card, loan or line of credit</option>
        </SelectInput>
      </Field>
      <p className="text-xs text-slate-500">
        Only accounts that hold money count toward safe to spend and overdraft warnings; debts go to Plan › Debt payoff.
        Following the balance, the type is re-checked each time the bank reports it.
      </p>
      {error && <p className="text-sm text-rose-600">{error}</p>}
      <div className="mt-2 flex justify-end gap-2">
        <SecondaryButton onClick={onCancel}>Cancel</SecondaryButton>
        <PrimaryButton type="submit">Save account</PrimaryButton>
      </div>
    </form>
  );
}
