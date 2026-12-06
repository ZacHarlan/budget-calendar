import { useState } from 'react';
import type { LocalListing, ProductOpportunity } from '../../types';
import { formatShortDate } from '../../services/dateUtils';
import { SecondaryButton } from '../ui/formControls';
import { useMoney } from '../ui/useMoney';
import { AVAILABILITY_LABEL, mapLink, OWNERSHIP_LABEL, RETAILER_LABEL, TIER_LABEL } from './labels';

/** What buying it locally would have changed, said plainly. */
export function Difference({ cents }: { cents: number }) {
  const money = useMoney();
  if (cents === 0) return <span className="text-slate-600">Same price</span>;
  return cents < 0 ? <span className="text-emerald-700">Save {money.abs(cents)}</span> : <span className="text-amber-700">Costs {money.abs(cents)} more</span>;
}

/**
 * One product the household buys, and where it's sold locally: the best
 * listing, what the period's purchases would have cost there, a year of it
 * when the history allows — and, opened, every listing as its page showed it.
 */
export function OpportunityCard({
  product,
  busy,
  canLookUp,
  listings,
  onLookUp,
  onAddToList,
  onFeedback,
  onFlag,
}: {
  product: ProductOpportunity;
  busy: boolean;
  canLookUp: boolean;
  listings: (productId: number) => Promise<{ listings: LocalListing[] }>;
  onLookUp: (productId: number) => Promise<void>;
  onAddToList: (productId: number) => Promise<void>;
  onFeedback: (productId: number, say: { saved?: boolean; dismissed?: boolean }) => Promise<void>;
  onFlag: (listingId: number, flagged: boolean) => Promise<void>;
}) {
  const money = useMoney();
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<LocalListing[] | null>(null);
  const best = product.best;

  const toggle = async () => {
    if (!open && found === null) setFound((await listings(product.productId)).listings);
    setOpen((shown) => !shown);
  };

  return (
    <li className="rounded-xl border border-slate-200 bg-white p-3 text-sm">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-1">
        <div className="min-w-0 flex-1">
          <p className="font-medium text-slate-900">
            {product.saved && (
              <span aria-label="Saved" className="mr-1 text-amber-500">
                ★
              </span>
            )}
            {product.name}
          </p>
          <p className="text-xs text-slate-500">
            {product.purchases} {product.purchases === 1 ? 'purchase' : 'purchases'}, {money.abs(product.spentCents)} — {product.retailerName ?? RETAILER_LABEL[product.retailer]}
            {product.yearly && ` · about ${product.yearly.purchasesPerYear} a year`}
            {product.limitedHistory && ' · too little history for a yearly figure'}
          </p>
        </div>
        {product.comparison && (
          <p className="text-right text-sm font-medium">
            <Difference cents={product.comparison.differenceCents} />
            <span className="block text-xs font-normal text-slate-500">
              {product.comparison.basis === 'unit' ? `${product.comparison.localPackage} at ${money.abs(product.comparison.localPriceCents)}, per unit` : `${money.abs(product.comparison.localPriceCents)} each`}
              {product.yearly?.differenceCents !== undefined && <> · a year: <Difference cents={product.yearly.differenceCents} /></>}
            </span>
          </p>
        )}
      </div>

      {best ? (
        <p className="mt-1 text-xs text-slate-700">
          <span className="font-medium">{best.storeName}</span>
          {best.miles !== undefined && ` · ${best.miles} mi`} · {OWNERSHIP_LABEL[best.ownership]} · {best.otherSize ? 'Same product, another size' : TIER_LABEL[best.tier]}
          {best.priceCents !== undefined ? ` · ${money.abs(best.priceCents)}` : ' · no price on its page'}
          {best.stale && <span className="text-amber-700"> · price checked over two weeks ago</span>}
          {product.localStores > 1 && ` · ${product.localStores} local stores in all`}
        </p>
      ) : (
        <p className="mt-1 text-xs text-slate-500">{product.equivalentOnly ? 'Only an equivalent (another brand, size or flavor) is sold locally.' : 'No local store found for it yet.'}</p>
      )}

      <div className="mt-2 flex flex-wrap gap-2">
        {best &&
          (product.onList ? (
            <SecondaryButton disabled aria-label={`On your list: ${product.name}`}>
              On your list ✓
            </SecondaryButton>
          ) : (
            <SecondaryButton disabled={busy} onClick={() => void onAddToList(product.productId)} aria-label={`Add to list: ${product.name}`}>
              Add to list
            </SecondaryButton>
          ))}
        <SecondaryButton disabled={busy} onClick={() => void onFeedback(product.productId, { saved: !product.saved })} aria-pressed={!!product.saved} aria-label={`${product.saved ? 'Saved' : 'Save'}: ${product.name}`}>
          {product.saved ? 'Saved' : 'Save'}
        </SecondaryButton>
        <SecondaryButton disabled={busy} onClick={() => void onFeedback(product.productId, { dismissed: !product.dismissed })} aria-label={`${product.dismissed ? 'Show again' : 'Not interested'}: ${product.name}`}>
          {product.dismissed ? 'Show again' : 'Not interested'}
        </SecondaryButton>
        <SecondaryButton onClick={() => void toggle()} aria-expanded={open} aria-label={`${open ? 'Hide stores' : 'Stores'}: where ${product.name} is sold`}>
          {open ? 'Hide stores' : 'Stores'}
        </SecondaryButton>
        {canLookUp && (
          <SecondaryButton disabled={busy} onClick={() => void onLookUp(product.productId)} aria-label={`Look it up again: ${product.name}`}>
            Look it up again
          </SecondaryButton>
        )}
      </div>

      {open && found && (
        <ul aria-label={`Where ${product.name} is sold`} className="mt-2 flex flex-col gap-2 border-t border-slate-100 pt-2 text-xs text-slate-700">
          {found.length === 0 && <li className="text-slate-500">Nothing found for it yet.</li>}
          {found.map((listing) => (
            <li key={listing.id} className="flex flex-col gap-0.5">
              <span>
                <span className="font-medium text-slate-900">{listing.store?.name ?? listing.storeName}</span>
                {listing.store?.miles !== undefined && ` · ${listing.store.miles} mi`}
                {listing.store && ` · ${OWNERSHIP_LABEL[listing.store.ownership]}`} · {listing.tier ? TIER_LABEL[listing.tier] : 'Not checked yet'}
              </span>
              <span className="text-slate-600">“{listing.title}”</span>
              <span>
                {listing.availability ? AVAILABILITY_LABEL[listing.availability] : 'Stock unknown'} ·{' '}
                {listing.priceCents !== undefined ? money.abs(listing.priceCents) : listing.priceText ? `${listing.priceText} reported, not on the page` : 'no price on the page'}
                {listing.checkedAt && ` · checked ${formatShortDate(listing.checkedAt.slice(0, 10))}`}
                {listing.stale && <span className="text-amber-700"> (stale)</span>}
              </span>
              {listing.flagged && <span className="text-amber-700">You said this isn’t the same product — it doesn’t count.</span>}
              <span className="flex flex-wrap gap-3">
                <a href={listing.url} target="_blank" rel="noreferrer" className="text-indigo-700 underline">
                  Store’s page
                </a>
                {listing.store && (
                  <a href={mapLink(listing.store.lat, listing.store.lon)} target="_blank" rel="noreferrer" className="text-indigo-700 underline">
                    Map
                  </a>
                )}
                <button
                  type="button"
                  className="text-indigo-700 underline"
                  disabled={busy}
                  onClick={async () => {
                    await onFlag(listing.id, !listing.flagged);
                    setFound((await listings(product.productId)).listings);
                  }}
                >
                  {listing.flagged ? 'Count it again' : 'Not the same product'}
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
