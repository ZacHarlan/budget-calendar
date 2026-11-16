import { useCallback, useMemo, useState } from 'react';
import type { Account, AccountFilter, AppSettings, ISODate, PriceChange, Subscription, SubscriptionOverlap } from '../types';
import { inFilter } from '../services/accountFilter';
import { todayISO } from '../services/dateUtils';
import { cancelledFrom, findSubscriptions, perCharge } from '../services/subscriptions';
import { useForecastInputs } from './useForecast';
import { useSettings } from './useSettings';

/**
 * The Subscriptions tab: what comes back at a steady price, what just got
 * dearer, and what is paid for twice. Found from the whole history (the same
 * code the email alerts use), then narrowed to the accounts in view — an
 * overlap shows when any of its subscriptions is in view, since paying twice
 * across two cards is exactly what it is for. Dismissing a finding is
 * remembered in settings, so neither the tab nor the email raises it again;
 * so is a subscription the user says they cancelled (from today), which
 * stops counting at once — unless it is charged again after that day.
 */
export function useSubscriptions(filter: AccountFilter): {
  loading: boolean;
  error: string | null;
  accounts: Account[];
  running: Subscription[];
  stopped: Subscription[];
  /** Cancelled by the user, and not charged since. */
  cancelled: Subscription[];
  /** Cancelled by the user, but charged again after that day. */
  chargedAfterCancelling: Subscription[];
  increases: { subscription: Subscription; change: PriceChange }[];
  overlaps: SubscriptionOverlap[];
  /** Per month, for the running subscriptions in view. */
  monthlyCents: number;
  dismiss: (key: string) => void;
  /** "We cancelled it": from today. */
  cancel: (subscription: Subscription) => void;
  /** Not cancelled after all (Undo, or "we signed up again"). */
  undoCancel: (subscription: Subscription) => void;
  /** The charge after cancelling was expected: the cancellation counts from that charge. */
  chargeExpected: (subscription: Subscription) => void;
  perCharge: (subscription: Subscription) => string;
} {
  const today = todayISO();
  const { state, error: loadError } = useForecastInputs(today);
  const { settings, loaded: settingsLoaded, error: settingsError, updateSettings } = useSettings();
  const [saveError, setSaveError] = useState<string | null>(null);
  // Not before the settings arrive: a cancelled subscription would show as running for a moment.
  const cancelledOn = useMemo(() => cancelledFrom(settings), [settings]);
  const found = useMemo(
    () => (state.loaded && settingsLoaded ? findSubscriptions(state.transactions, today, cancelledOn) : null),
    [state, today, settingsLoaded, cancelledOn],
  );
  const dismissed = useMemo(() => new Set(settings.dismissedSubscriptionFindings ?? []), [settings.dismissedSubscriptionFindings]);

  const inView = useCallback((subscription: Subscription) => inFilter(filter, subscription.accountId), [filter]);
  const subscriptions = (found?.subscriptions ?? []).filter(inView);
  const running = subscriptions.filter((subscription) => subscription.active);
  const isCancelled = (subscription: Subscription) => subscription.cancelledOn !== undefined && !subscription.chargedAfterCancel;

  const save = useCallback(
    (next: AppSettings) => {
      setSaveError(null);
      updateSettings(next).catch((caught: unknown) => {
        setSaveError(caught instanceof Error ? caught.message : 'That could not be saved.');
      });
    },
    [updateSettings],
  );
  const dismiss = useCallback(
    (key: string) => {
      if (settingsLoaded && !dismissed.has(key)) save({ ...settings, dismissedSubscriptionFindings: [...dismissed, key].sort() });
    },
    [dismissed, save, settings, settingsLoaded],
  );
  /** The subscription cancelled from `on`, or (null) not cancelled. */
  const setCancelled = useCallback(
    (subscription: Subscription, on: ISODate | null) => {
      if (!settingsLoaded) return;
      const others = (settings.cancelledSubscriptions ?? []).filter((each) => each.key !== subscription.key);
      save({ ...settings, cancelledSubscriptions: on ? [...others, { key: subscription.key, on }] : others });
    },
    [save, settings, settingsLoaded],
  );
  const cancel = useCallback((subscription: Subscription) => setCancelled(subscription, today), [setCancelled, today]);
  const undoCancel = useCallback((subscription: Subscription) => setCancelled(subscription, null), [setCancelled]);
  const chargeExpected = useCallback((subscription: Subscription) => setCancelled(subscription, subscription.lastDate), [setCancelled]);

  return {
    loading: !(state.loaded && settingsLoaded) && !loadError && !settingsError,
    error: loadError ?? settingsError ?? saveError,
    accounts: state.accounts,
    running,
    stopped: subscriptions.filter((subscription) => !subscription.active && !isCancelled(subscription)),
    cancelled: subscriptions.filter(isCancelled),
    chargedAfterCancelling: (found?.chargedAfterCancelling ?? []).map(({ subscription }) => subscription).filter(inView),
    increases: (found?.increases ?? []).filter(({ subscription, change }) => inView(subscription) && !dismissed.has(change.key)),
    overlaps: (found?.overlaps ?? []).filter((overlap) => overlap.subscriptions.some(inView) && !dismissed.has(overlap.key)),
    monthlyCents: running.reduce((sum, subscription) => sum + subscription.monthlyCents, 0),
    dismiss,
    cancel,
    undoCancel,
    chargeExpected,
    perCharge,
  };
}
