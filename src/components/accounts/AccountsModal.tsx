import { useState } from 'react';
import type { Account } from '../../types';
import { useMutations } from '../../hooks/useMutations';
import { useMoney } from '../ui/useMoney';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { Modal } from '../ui/Modal';
import { PrimaryButton, SecondaryButton } from '../ui/formControls';
import { AccountForm } from './AccountForm';
import { ImportBatches } from './ImportBatches';
import { OfxImport } from './OfxImport';

interface AccountsModalProps {
  accounts: Account[];
  onClose: () => void;
  /** Accounts come only from the bank: this opens Sync bank. */
  onAddFromBank: () => void;
}

/**
 * The accounts the bank sync brought in: rename one, say what kind it is, or
 * delete it together with everything that hangs off it. There is no creating
 * accounts by hand — a new account is added in SimpleFIN Bridge and arrives
 * with the next Sync bank.
 */
export function AccountsModal({ accounts, onClose, onAddFromBank }: AccountsModalProps) {
  const money = useMoney();
  const mutations = useMutations();
  const [editing, setEditing] = useState<Account | null>(null);
  const [deleting, setDeleting] = useState<Account | null>(null);
  const [importing, setImporting] = useState(false);
  const [managingImports, setManagingImports] = useState(false);

  if (deleting) {
    return (
      <ConfirmDialog
        title="Delete account"
        message={`Delete "${deleting.name}" and ALL of its data — every transaction, recurring rule, and exception? This cannot be undone.`}
        confirmLabel="Delete account"
        onCancel={() => setDeleting(null)}
        onConfirm={async () => {
          await mutations.removeAccount(deleting.id!);
          setDeleting(null);
        }}
      />
    );
  }

  if (managingImports) {
    return (
      <Modal title="Imported history" onClose={onClose} wide>
        <ImportBatches onDone={() => setManagingImports(false)} />
      </Modal>
    );
  }

  if (importing) {
    return (
      <Modal title="Import history (OFX)" onClose={onClose} wide>
        <OfxImport accounts={accounts} onDone={() => setImporting(false)} />
      </Modal>
    );
  }

  if (editing?.id !== undefined) {
    const id = editing.id;
    return (
      <Modal title="Edit account" onClose={onClose}>
        <AccountForm
          account={editing}
          onCancel={() => setEditing(null)}
          onSubmit={async ({ kind, ...values }) => {
            // A Type left alone sends nothing; "follow the balance" travels as null (undefined on the wire).
            await mutations.editAccount(id, { ...values, ...(kind !== undefined && { kind: kind ?? undefined }) });
            setEditing(null);
          }}
        />
      </Modal>
    );
  }

  return (
    <Modal title="Accounts" onClose={onClose}>
      {accounts.length === 0 ? (
        <p className="py-6 text-center text-sm text-slate-500">
          No accounts yet. Connect your bank (Settings › Bank, then Sync bank), or import a file your bank's website lets you download (OFX, QFX or QBO).
        </p>
      ) : (
        <ul className="flex max-h-96 flex-col gap-2 overflow-y-auto">
          {accounts.map((account) => (
            <li key={account.id} className="flex items-center gap-3 rounded-lg border border-slate-200 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-slate-800">{account.name}</p>
                <p className="text-xs text-slate-500">
                  Starts at{' '}
                  <span className={`tabular-nums ${account.startingBalanceCents < 0 ? 'text-rose-600' : ''}`}>
                    {money.cents(account.startingBalanceCents)}
                  </span>{' '}
                  as of {account.startingBalanceDate}
                </p>
              </div>
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => setEditing(account)}
                  className="rounded px-2 py-1 text-xs font-medium text-indigo-600 hover:bg-indigo-50"
                >
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() => setDeleting(account)}
                  className="rounded px-2 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50"
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex items-center justify-between gap-3">
        <p className="text-xs text-slate-500">Add a card or account from the bank (SimpleFIN), or from a bank file: an import can make the account.</p>
        <div className="flex gap-2">
          {accounts.length > 0 && <SecondaryButton onClick={() => setManagingImports(true)}>Imported history</SecondaryButton>}
          <SecondaryButton onClick={() => setImporting(true)}>Import history (OFX)</SecondaryButton>
          <PrimaryButton onClick={onAddFromBank}>Add from bank</PrimaryButton>
        </div>
      </div>
    </Modal>
  );
}
