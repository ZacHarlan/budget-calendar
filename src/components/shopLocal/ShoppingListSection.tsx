import type { ShoppingListView } from '../../types';
import { formatShortDate } from '../../services/dateUtils';
import { Card } from '../ui/dataDisplay';
import { SecondaryButton } from '../ui/formControls';
import { useMoney } from '../ui/useMoney';
import { mapLink } from './labels';

/**
 * Plan › Local shopping › Your local shopping list: the stops (the fewest
 * stores that carry it all), each with its items, a subtotal from the
 * stores' pages beside what the same items cost before, and a map — then
 * "Did you buy it there?" for a later charge at a stop, and what was bought.
 * Nothing is marked bought without the user's word.
 */
export function ShoppingListSection({
  list,
  busy,
  onBought,
  onRemove,
  onAnswer,
}: {
  list: ShoppingListView;
  busy: boolean;
  onBought: (itemId: number, storeId: number | null) => Promise<void>;
  onRemove: (itemId: number) => Promise<void>;
  onAnswer: (itemId: number, transactionId: number, yes: boolean, storeId: number) => Promise<void>;
}) {
  const money = useMoney();
  const empty = list.stops.length === 0 && list.unplaced.length === 0;

  return (
    <Card title="Your local shopping list">
      {list.suggestions.length > 0 && (
        <ul aria-label="Did you buy it there?" className="mb-3 flex flex-col gap-2">
          {list.suggestions.map((suggestion) => (
            <li key={`${suggestion.itemId}-${suggestion.transaction.id}`} className="flex flex-wrap items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-sm text-indigo-900">
              <span className="mr-auto">
                Did you buy <strong>{suggestion.productName}</strong> at {suggestion.storeName}? There’s a {money.abs(suggestion.transaction.amountCents)} charge there on{' '}
                {formatShortDate(suggestion.transaction.date)}.
              </span>
              <SecondaryButton disabled={busy} onClick={() => void onAnswer(suggestion.itemId, suggestion.transaction.id, true, suggestion.storeId)}>
                Yes
              </SecondaryButton>
              <SecondaryButton disabled={busy} onClick={() => void onAnswer(suggestion.itemId, suggestion.transaction.id, false, suggestion.storeId)}>
                No
              </SecondaryButton>
            </li>
          ))}
        </ul>
      )}

      {empty ? (
        <p className="text-sm text-slate-500">Nothing on it. Use Add to list on a product above.</p>
      ) : (
        <ol aria-label="Stops" className="flex flex-col gap-3">
          {list.stops.map((stop) => (
            <li key={stop.storeId} className="rounded-lg border border-slate-200 p-3 text-sm">
              <p className="flex flex-wrap items-baseline gap-x-3">
                <span className="font-semibold text-slate-900">{stop.storeName}</span>
                {stop.miles !== undefined && <span className="text-xs text-slate-500">{stop.miles} mi</span>}
                <a href={mapLink(stop.lat, stop.lon)} target="_blank" rel="noreferrer" className="text-xs text-indigo-700 underline">
                  Map
                </a>
                {stop.website && (
                  <a href={stop.website} target="_blank" rel="noreferrer" className="text-xs text-indigo-700 underline">
                    Website
                  </a>
                )}
              </p>
              <ul aria-label={`At ${stop.storeName}`} className="mt-1 flex flex-col gap-1">
                {stop.items.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-center gap-2">
                    <span className="mr-auto">
                      {item.name}
                      {item.otherSize && <span className="text-xs text-slate-500"> (another size)</span>}
                      <span className="ml-2 text-xs text-slate-500">
                        {item.priceCents !== undefined ? money.abs(item.priceCents) : 'no price on its page'}
                        {item.lastPaidCents !== undefined && ` · ${money.abs(item.lastPaidCents)} last time`}
                      </span>
                    </span>
                    <SecondaryButton disabled={busy} onClick={() => void onBought(item.id, stop.storeId)} aria-label={`Bought ${item.name}`}>
                      Bought
                    </SecondaryButton>
                    <SecondaryButton disabled={busy} onClick={() => void onRemove(item.id)} aria-label={`Take ${item.name} off the list`}>
                      Remove
                    </SecondaryButton>
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-xs text-slate-600">
                Here: {money.abs(stop.subtotalCents)}
                {stop.beforeCents > 0 && ` for what was ${money.abs(stop.beforeCents)} last time`}
                {stop.unpriced > 0 && ` · ${stop.unpriced} without a price on the store’s page`}
              </p>
            </li>
          ))}
        </ol>
      )}
      {list.unplaced.length > 0 && (
        <p className="mt-2 text-xs text-slate-500">No local store found yet for: {list.unplaced.map((item) => item.name).join(', ')}.</p>
      )}
      {list.bought.length > 0 && (
        <div className="mt-3 border-t border-slate-100 pt-2 text-xs text-slate-600">
          <p className="font-medium text-slate-700">Bought locally this past year</p>
          <ul aria-label="Bought locally">
            {list.bought.map((entry) => (
              <li key={entry.id}>
                {entry.productName}
                {entry.storeName && ` at ${entry.storeName}`} — {formatShortDate(entry.boughtAt.slice(0, 10))}
                {entry.by === 'confirmed' ? ' (a charge you confirmed)' : ' (you said so)'}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
