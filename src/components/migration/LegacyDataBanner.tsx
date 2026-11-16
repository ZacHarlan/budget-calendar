import { useLegacyMigration } from '../../hooks/useLegacyMigration';

/**
 * Shown when this browser still holds data from before the app moved to
 * Postgres. Moving copies it to the server; the browser copy is untouched.
 */
export function LegacyDataBanner() {
  const { pending, result, error, busy, migrate, dismiss } = useLegacyMigration();

  if (result) {
    return (
      <div role="status" className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
        Moved {result.accounts} accounts, {result.transactions} transactions, and {result.recurringRules} recurring
        rules into the database.
      </div>
    );
  }
  if (!pending) return null;

  return (
    <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <p>
        This browser holds data from before Budget Calendar moved to its database:{' '}
        <strong>
          {pending.accounts.length} accounts, {pending.transactions.length} transactions,{' '}
          {pending.recurringRules.length} recurring rules
        </strong>
        . Move it over? The browser copy is kept as a backup.
      </p>
      {error && (
        <p role="alert" className="mt-1 text-rose-700">
          {error}
        </p>
      )}
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          onClick={() => void migrate()}
          disabled={busy}
          className="rounded-lg bg-amber-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-amber-700 disabled:opacity-50"
        >
          {busy ? 'Moving…' : 'Move to database'}
        </button>
        <button
          type="button"
          onClick={dismiss}
          disabled={busy}
          className="rounded-lg border border-amber-300 px-3 py-1.5 text-sm font-medium text-amber-900 hover:bg-amber-100"
        >
          Don't ask again
        </button>
      </div>
    </div>
  );
}
