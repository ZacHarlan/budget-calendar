import type { Account } from '../../types';
import { useOfxImport } from '../../hooks/useOfxImport';
import { formatShortDate } from '../../services/dateUtils';
import { useMoney } from '../ui/useMoney';
import { PrimaryButton, SecondaryButton, SelectInput } from '../ui/formControls';

/**
 * History from banks' OFX exports (QFX and QBO are the same format): pick one
 * or more files, check which account each statement goes into and how much of
 * it is new, then import. What the bank sync already has is never added twice.
 */
export function OfxImport({
  accounts,
  onDone,
  onCancel = onDone,
  firstRun = false,
}: {
  accounts: Account[];
  onDone: () => void;
  /** Cancel before importing (default: the same as done). */
  onCancel?: () => void;
  /** In the welcome: nothing is here yet, so say where the file comes from; the step's own Next carries on (no Done). */
  firstRun?: boolean;
}) {
  const money = useMoney();
  const { files, choose, results, error, busy, open, confirm, reset } = useOfxImport();
  const newRows = files.reduce(
    (sum, file) =>
      sum +
      (file.preview?.statements.reduce((inFile, statement) => {
        const choice = file.choices[statement.index];
        return inFile + (choice === 'new' ? statement.transactionCount : choice ? (statement.byAccount[choice]?.newCount ?? 0) : 0);
      }, 0) ?? 0),
    0,
  );

  if (results) {
    return (
      <div className="flex flex-col gap-3">
        <ul className="flex flex-col gap-1 text-sm text-slate-700">
          {results.flatMap(({ name, result }) =>
            result.accounts.map((account) => (
              <li key={`${name}-${account.accountId}`}>
                <span className="font-medium text-slate-900">{account.accountName}</span>
                {account.created && <span className="ml-1 rounded bg-emerald-50 px-1.5 py-0.5 text-xs font-medium text-emerald-700">New account</span>} ({name}):{' '}
                {account.imported} added, {account.duplicates} already there
              </li>
            )),
          )}
          {results.every(({ result }) => result.accounts.length === 0) && <li>Nothing was imported.</li>}
        </ul>
        {results.some(({ result }) => result.categorizing) && <p className="text-sm text-slate-600">New kinds of transactions are being categorized in the background.</p>}
        {error && (
          <p role="alert" className="text-sm text-rose-600">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <SecondaryButton onClick={reset}>Import more files</SecondaryButton>
          {!firstRun && <PrimaryButton onClick={onDone}>Done</PrimaryButton>}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {firstRun ? (
        <p className="text-sm text-slate-600">
          On your bank&apos;s website, open the account and look for <strong className="font-medium">Download</strong> or{' '}
          <strong className="font-medium">Export</strong>; choose <strong className="font-medium">OFX</strong> (QFX or QBO work too). Pick the file here
          — several at once is fine. Each becomes an account you can rename later.
        </p>
      ) : (
        <p className="text-sm text-slate-600">
          Older history from your banks' websites: download the <strong className="font-medium">OFX</strong> exports (QFX or QBO work too) and pick them
          here — as many as you like at once. Transactions the bank sync already brought in are recognized and not added twice.
        </p>
      )}
      <input
        type="file"
        aria-label="OFX files"
        multiple
        accept=".ofx,.qfx,.qbo,application/x-ofx"
        disabled={busy}
        onChange={(event) => {
          const picked = [...(event.target.files ?? [])];
          if (picked.length > 0) void open(picked);
        }}
        className="text-sm"
      />
      {busy && files.length === 0 && <p className="text-sm text-slate-500">Reading…</p>}
      {files.map((file, fileIndex) => (
        <section key={`${file.name}-${fileIndex}`} aria-label={file.name} className="flex flex-col gap-2">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{file.name}</p>
          {file.error && (
            <p role="alert" className="text-sm text-rose-600">
              {file.error}
            </p>
          )}
          {file.preview?.statements.map((statement) => {
            const choice = file.choices[statement.index] ?? null;
            const counts = choice === 'new' ? { newCount: statement.transactionCount, duplicateCount: 0 } : choice ? statement.byAccount[choice] : undefined;
            return (
              <div key={statement.index} className="rounded-lg border border-slate-200 p-3 text-sm">
                <p className="font-medium text-slate-900">
                  {statement.kind === 'card' ? 'Card' : 'Account'} {statement.accountHint}: {statement.transactionCount} transactions
                  {statement.from && statement.to ? `, ${formatShortDate(statement.from)} – ${formatShortDate(statement.to)}` : ''}
                </p>
                {statement.balance && (
                  <p className="text-xs text-slate-500">
                    Balance {money.cents(statement.balance.amountCents)} on {formatShortDate(statement.balance.date)}
                  </p>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <SelectInput
                    aria-label={`Import ${statement.accountHint} into`}
                    className="!w-auto"
                    value={choice ?? ''}
                    onChange={(e) => choose(fileIndex, statement.index, e.target.value === '' ? null : e.target.value === 'new' ? 'new' : Number(e.target.value))}
                  >
                    <option value="">Don't import</option>
                    <option value="new">New account: {statement.newAccount.name}</option>
                    {accounts.map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.name}
                      </option>
                    ))}
                  </SelectInput>
                  {counts && (
                    <span className="text-xs text-slate-600">
                      {counts.newCount} new, {counts.duplicateCount} already there
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </section>
      ))}
      {files.length > 1 && (
        <p className="text-xs text-slate-500">Files are imported one after another, so overlapping exports don't add anything twice (the counts above are for each file on its own).</p>
      )}
      {error && (
        <p role="alert" className="text-sm text-rose-600">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <SecondaryButton onClick={onCancel}>Cancel</SecondaryButton>
        <PrimaryButton onClick={() => void confirm()} disabled={busy || !newRows}>
          {busy ? 'Working…' : `Import${newRows ? ` ${newRows}` : ''}`}
        </PrimaryButton>
      </div>
    </div>
  );
}
