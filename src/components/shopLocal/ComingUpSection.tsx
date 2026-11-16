import type { LocalDeal } from '../../types';
import { formatShortDate } from '../../services/dateUtils';
import { Card } from '../ui/dataDisplay';
import { SecondaryButton } from '../ui/formControls';
import { useMoney } from '../ui/useMoney';

/**
 * Plan › Local shopping › Coming up: something bought regularly, due again
 * within a week, that a local store's page priced below what was paid last
 * time — the same line the daily email gives. In stock only when the page
 * said so.
 */
export function ComingUpSection({ deals, busy, onAddToList }: { deals: (LocalDeal & { onList: boolean })[]; busy: boolean; onAddToList: (productId: number) => Promise<void> }) {
  const money = useMoney();
  return (
    <Card title="Coming up — cheaper locally">
      <ul aria-label="Coming up" className="flex flex-col gap-2">
        {deals.map((deal) => (
          <li key={deal.key} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm">
            <div className="min-w-0 flex-1">
              <p className="font-medium text-slate-900">{deal.name}</p>
              <p className="text-xs text-slate-700">
                {deal.storeName}: {money.abs(deal.priceCents)} — you paid {money.abs(deal.lastPaidCents)} last time ({money.abs(deal.lastPaidCents - deal.priceCents)} less).
              </p>
              <p className="text-xs text-slate-500">
                Usually bought again around {formatShortDate(deal.dueDate)} · {deal.inStock ? 'In stock, its page says' : 'Its page doesn’t say whether they have it on hand'}
                {deal.recurringName && ` · your recurring “${deal.recurringName}” entry`}
              </p>
            </div>
            {deal.onList ? (
              <SecondaryButton disabled aria-label={`${deal.name} is on your list`}>
                On your list ✓
              </SecondaryButton>
            ) : (
              <SecondaryButton disabled={busy} onClick={() => void onAddToList(deal.productId)} aria-label={`Add ${deal.name} to your list`}>
                Add to list
              </SecondaryButton>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
