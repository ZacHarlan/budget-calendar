import { useId } from 'react';
import type { AccountFilter, PriceChange, Subscription } from '../../types';
import { useSubscriptions } from '../../hooks/useSubscriptions';
import { formatShortDate } from '../../services/dateUtils';
import { Card, StatTile } from '../ui/dataDisplay';
import { useMoney } from '../ui/useMoney';

/**
 * The Subscriptions view (header tab): what comes back at a steady price,
 * what just got dearer, and what is paid for twice or several times over.
 * Follows the header's account filter; an overlap shows when any of its
 * subscriptions is in view. "We cancelled it" moves one to the Cancelled
 * list at once; a charge after that day brings it back with a warning.
 */
export function SubscriptionsPage({ filter }: { filter: AccountFilter }) {
  const money = useMoney();
  const { loading, error, accounts, running, stopped, cancelled, chargedAfterCancelling, increases, overlaps, monthlyCents, dismiss, cancel, undoCancel, chargeExpected, perCharge } =
    useSubscriptions(filter);
  const cancelledHeading = useId();
  const accountName = (id: number) => accounts.find((account) => account.id === id)?.name ?? '';
  const name = (subscription: Subscription) => subscription.service?.name ?? subscription.name;
  const percent = (change: PriceChange) => money.percent(((change.toCents - change.fromCents) / change.fromCents) * 100);

  if (error && !running.length) {
    return (
      <p role="alert" className="text-sm text-rose-600">
        {error}
      </p>
    );
  }
  if (loading) return <p className="text-sm text-slate-500">Looking for subscriptions…</p>;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatTile label="Running" value={String(running.length)} note={running.length === 1 ? 'subscription' : 'subscriptions'} />
        <StatTile label="Per month" value={money.abs(monthlyCents)} note="what they cost together" />
        <StatTile label="Per year" value={money.abs(Math.round(monthlyCents * 12))} />
      </div>

      {error && (
        <p role="alert" className="text-sm text-rose-600">
          {error}
        </p>
      )}

      {chargedAfterCancelling.length > 0 && (
        <Card title="Charged after you cancelled">
          <ul className="flex flex-col gap-2">
            {chargedAfterCancelling.map((subscription) => (
              <li key={subscription.key} className="flex flex-wrap items-start gap-3 rounded-lg bg-rose-50 px-3 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-slate-900">
                    {name(subscription)}: {money.abs(subscription.amountCents)} on {formatShortDate(subscription.lastDate)}, after you cancelled it on{' '}
                    {formatShortDate(subscription.cancelledOn!)}
                  </p>
                  <p className="text-xs text-slate-600">
                    On {accountName(subscription.accountId)}. Check the cancellation went through, and ask them for a refund.
                  </p>
                </div>
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() => chargeExpected(subscription)}
                    aria-label={`${name(subscription)}: that charge was expected`}
                    className="rounded px-2 py-1 text-xs font-medium text-slate-600 hover:bg-rose-100"
                  >
                    That was expected
                  </button>
                  <button
                    type="button"
                    onClick={() => undoCancel(subscription)}
                    aria-label={`${name(subscription)}: we signed up again`}
                    className="rounded px-2 py-1 text-xs font-medium text-slate-600 hover:bg-rose-100"
                  >
                    We signed up again
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {increases.length > 0 && (
        <Card title="Price went up">
          <ul className="flex flex-col gap-2">
            {increases.map(({ subscription, change }) => (
              <li key={change.key} className="flex items-start gap-3 rounded-lg bg-amber-50 px-3 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-slate-900">
                    {name(subscription)}: {money.abs(change.fromCents)} → {money.abs(change.toCents)} {perCharge(subscription)} ({percent(change)} more)
                  </p>
                  <p className="text-xs text-slate-600">
                    First charged {formatShortDate(change.date)} on {accountName(subscription.accountId)} · about{' '}
                    {money.abs(Math.round(((change.toCents - change.fromCents) * 365.25) / subscription.cadenceDays))} more a year. If you didn&apos;t
                    agree to it, cancel or ask for the old price.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => dismiss(change.key)}
                  aria-label={`Dismiss the price rise for ${subscription.service?.name ?? subscription.name}`}
                  className="rounded px-2 py-1 text-xs font-medium text-slate-600 hover:bg-amber-100"
                >
                  Dismiss
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {overlaps.length > 0 && (
        <Card title="Paying more than once?">
          <ul className="flex flex-col gap-2">
            {overlaps.map((overlap) => (
              <li key={overlap.key} className="flex items-start gap-3 rounded-lg bg-slate-50 px-3 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-slate-900">
                    {overlap.kind === 'same-service'
                      ? `${overlap.label}: ${overlap.subscriptions.length} subscriptions`
                      : `${overlap.subscriptions.length} ${overlap.label}`}
                    , {money.abs(overlap.monthlyCents)} a month together
                  </p>
                  <p className="text-xs text-slate-600">
                    {overlap.subscriptions
                      .map((subscription) => `${name(subscription)} ${money.abs(subscription.amountCents)} ${perCharge(subscription)} (${accountName(subscription.accountId)})`)
                      .join(' · ')}
                  </p>
                  <p className="text-xs text-slate-500">
                    {overlap.kind === 'same-service' ? 'The same service billed more than once. If they are different plans, dismiss this.' : 'Do you use them all?'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => dismiss(overlap.key)}
                  aria-label={`Dismiss: ${overlap.label}`}
                  className="rounded px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"
                >
                  These are fine
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="Subscriptions">
        {running.length === 0 ? (
          <p className="py-4 text-center text-sm text-slate-500">
            {cancelled.length > 0 || stopped.length > 0
              ? 'Nothing running right now.'
              : 'No subscriptions found. They appear after the same price is charged on a steady rhythm a few times.'}
          </p>
        ) : (
          <div className="relative overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
                  <th className="py-2 pr-3 font-medium">Name</th>
                  <th className="py-2 pr-3 font-medium">Account</th>
                  <th className="py-2 pr-3 font-medium">How often</th>
                  <th className="py-2 pr-3 text-right font-medium">Price</th>
                  <th className="py-2 pr-3 text-right font-medium">Per month</th>
                  <th className="py-2 pr-3 font-medium">Price history</th>
                  <th className="py-2 font-medium">
                    <span className="sr-only">Cancelled?</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {running.map((subscription) => (
                  <tr key={subscription.key} className="border-b border-slate-100 align-top">
                    <td className="py-2 pr-3">
                      <span className="font-medium text-slate-900">{name(subscription)}</span>
                      <span className="block text-xs text-slate-500">
                        since {formatShortDate(subscription.firstDate)} · last {formatShortDate(subscription.lastDate)}
                      </span>
                    </td>
                    <td className="py-2 pr-3 text-slate-600">{accountName(subscription.accountId)}</td>
                    <td className="py-2 pr-3 text-slate-600">{subscription.cadenceLabel}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{money.abs(subscription.amountCents)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{money.abs(subscription.monthlyCents)}</td>
                    <td className="py-2 pr-3 text-xs text-slate-600">
                      {subscription.changes.length === 0
                        ? 'No change'
                        : subscription.changes
                            .slice(-3)
                            .map((change) => `${formatShortDate(change.date)}: ${money.abs(change.fromCents)} → ${money.abs(change.toCents)}`)
                            .join(' · ')}
                    </td>
                    <td className="py-2 text-right">
                      {/* One charged since cancelling has its own warning above. */}
                      {!subscription.chargedAfterCancel && (
                        <button
                          type="button"
                          onClick={() => cancel(subscription)}
                          aria-label={`We cancelled ${name(subscription)}`}
                          className="whitespace-nowrap rounded px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"
                        >
                          We cancelled it
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {cancelled.length > 0 && (
        <details aria-labelledby={cancelledHeading} className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
          <summary id={cancelledHeading} className="cursor-pointer font-semibold text-slate-900">
            Cancelled ({cancelled.length})
          </summary>
          <ul className="mt-2 flex flex-col gap-1 text-slate-600">
            {cancelled.map((subscription) => (
              <li key={subscription.key} className="flex items-center gap-2">
                <span className="min-w-0 flex-1">
                  {name(subscription)} — {money.abs(subscription.amountCents)} {perCharge(subscription)}, cancelled {formatShortDate(subscription.cancelledOn!)}
                  {accountName(subscription.accountId) && ` (${accountName(subscription.accountId)})`}
                </span>
                <button
                  type="button"
                  onClick={() => undoCancel(subscription)}
                  aria-label={`Undo: ${name(subscription)} is not cancelled`}
                  className="rounded px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"
                >
                  Undo
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}

      {stopped.length > 0 && (
        <details className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
          <summary className="cursor-pointer font-semibold text-slate-900">Stopped ({stopped.length})</summary>
          <ul className="mt-2 flex flex-col gap-1 text-slate-600">
            {stopped.map((subscription) => (
              <li key={subscription.key}>
                {name(subscription)} — {money.abs(subscription.amountCents)} {perCharge(subscription)}, last charged {formatShortDate(subscription.lastDate)}
                {accountName(subscription.accountId) && ` (${accountName(subscription.accountId)})`}
              </li>
            ))}
          </ul>
        </details>
      )}

      <p className="text-xs text-slate-500">
        A subscription is the same price charged on a steady rhythm (every 2 weeks to yearly) by a streaming, phone, internet, insurance, fitness,
        entertainment or car service, or by a well-known subscription service. Utilities are left out: budget billing changes are not price rises.
        Price rises, overlaps and a charge after you cancelled are emailed once when email alerts are on. A charge that posts within a few days of the
        day you say you cancelled is taken as made before it, since banks post a day or more late.
      </p>
    </div>
  );
}
