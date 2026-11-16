import { useCallback, useMemo, useState } from 'react';
import type { Account, AccountFilter } from '../types';
import { filterLabel, pickAccounts, selectionStillThere, singleAccountOf } from '../services/accountFilter';
import { useSettings } from './useSettings';

interface AccountSelection {
  /** "all", or the accounts picked (ids ascending). */
  filter: AccountFilter;
  /** Picks All combined, or some accounts — every account picked is All combined. */
  setFilter: (filter: AccountFilter) => void;
  /** How the selection reads: "All combined", the account's name, "Checking + Savings", "3 accounts". */
  label: string;
  /** The one account in view, when there is exactly one (new entries default to it). */
  singleAccountId: number | undefined;
  /** More than one account is in view (lists say which account each entry is from). */
  several: boolean;
}

/**
 * The header's account filter: All combined, one account, or several.
 * Whatever the user picks becomes the default the app opens on next time —
 * stored in the server-side settings (Postgres is the only store), so it
 * follows the user across browsers.
 */
export function useAccountFilter(accounts: Account[], accountsLoading: boolean): AccountSelection {
  const { settings, loaded, updateSettings } = useSettings();
  /** This session's pick; wins over the stored default immediately. */
  const [picked, setPicked] = useState<AccountFilter | null>(null);

  const setFilter = useCallback(
    (next: AccountFilter) => {
      const filter = next === 'all' ? 'all' : pickAccounts(next, accounts);
      setPicked(filter);
      // Before settings load, `settings` is a fallback: saving it would clobber the real ones.
      if (loaded) void updateSettings({ ...settings, defaultAccountFilter: filter });
    },
    [accounts, loaded, settings, updateSettings],
  );

  const wanted = picked ?? settings.defaultAccountFilter ?? 'all';
  // Accounts deleted since drop out of a remembered selection (none left: everything) —
  // judged only once accounts have loaded, so startup doesn't flash "all".
  const filter = useMemo(() => (accountsLoading ? wanted : selectionStillThere(wanted, accounts)), [wanted, accounts, accountsLoading]);

  return {
    filter,
    setFilter,
    label: filterLabel(filter, accounts),
    singleAccountId: singleAccountOf(filter),
    several: filter === 'all' ? accounts.length > 1 : filter.length > 1,
  };
}
