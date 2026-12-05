import { useState } from 'react';
import type { RetailerKind, StoreOwnership } from '../../types';
import { type LocalPeriod, type OpportunitySort, useShopLocalPage } from '../../hooks/useShopLocalPage';
import { Card, StatTile } from '../ui/dataDisplay';
import { PrimaryButton, SecondaryButton, SelectInput, TextInput } from '../ui/formControls';
import { useMoney } from '../ui/useMoney';
import { mapLink, OWNERSHIP_LABEL, RETAILER_LABEL } from './labels';
import { Difference, OpportunityCard } from './OpportunityCard';
import { ComingUpSection } from './ComingUpSection';
import { ShoppingListSection } from './ShoppingListSection';

const PERIODS: { id: LocalPeriod; label: string }[] = [
  { id: 'this-month', label: 'This month' },
  { id: 'last-90', label: 'Last 90 days' },
  { id: 'trailing-12', label: 'Last 12 months' },
  { id: 'calendar-year', label: 'This year' },
  { id: 'custom', label: 'Pick dates' },
];
const SORTS: { id: OpportunitySort; label: string }[] = [
  { id: 'spend', label: 'Most spent' },
  { id: 'savings', label: 'Most saved (least extra)' },
  { id: 'closest', label: 'Closest store' },
  { id: 'frequent', label: 'Bought most often' },
];
const OWNERSHIPS: StoreOwnership[] = ['independent', 'local-chain', 'regional', 'national', 'unknown'];
/** The bar's three parts — every analyzed cent in exactly one. */
const SPLIT_COLORS = { actual: '#059669', alternative: '#4f46e5', none: '#cbd5e1' };

/**
 * Plan › Local shopping — Local Shopping Opportunities. Every figure comes
 * from the server (src/services/shopLocal.ts); the page only shows them, in
 * six parts: the overview, the spending split, the best opportunities,
 * repeat purchases, the local businesses, and progress. Opportunities (what
 * COULD go to local businesses) and actual local spending (what DOES) are
 * never mixed. Reading the page never looks anything up.
 */
export function ShopLocalPage({ onOpenSettings, demo = false }: { onOpenSettings: () => void; demo?: boolean }) {
  const money = useMoney();
  const page = useShopLocalPage();
  const { summary, status, error } = page;
  const [scoreOpen, setScoreOpen] = useState(false);
  const settings = status?.settings;

  const header = (
    <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4">
      <div className="mr-auto min-w-0">
        <h1 className="text-base font-semibold text-slate-900">Local Shopping Opportunities</h1>
        <p className="text-xs text-slate-500">
          Stores near you that sell what you buy — from your receipts and Amazon orders. Matches are checked on the stores’ own pages; nothing is assumed.
        </p>
      </div>
      <SelectInput aria-label="Period" className="!w-44" value={page.period} onChange={(e) => page.setPeriod(e.target.value as LocalPeriod)}>
        {PERIODS.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </SelectInput>
      {page.period === 'custom' && (
        <span className="flex items-center gap-1 text-xs text-slate-600">
          <TextInput type="date" aria-label="From" className="!w-36" value={page.custom.from} onChange={(e) => e.target.value && page.setCustom({ ...page.custom, from: e.target.value })} />
          to
          <TextInput type="date" aria-label="To" className="!w-36" value={page.custom.to} onChange={(e) => e.target.value && page.setCustom({ ...page.custom, to: e.target.value })} />
        </span>
      )}
    </div>
  );

  if (error) {
    return (
      <main className="flex flex-col gap-4">
        {header}
        <p role="alert" className="text-sm text-rose-600">
          {error}
        </p>
      </main>
    );
  }
  if (!summary || !status || !settings) {
    return (
      <main className="flex flex-col gap-4">
        {header}
        <p className="text-sm text-slate-500">Loading…</p>
      </main>
    );
  }

  // Why there's little or nothing to show yet — said, never padded with made-up figures.
  const notice = demo
    ? 'Made-up stores and matches for the made-up household: the demo looks nothing up.'
    : !settings.enabled
    ? 'Shop Local is off. Turn it on, and set your shopping area, in Settings › Shop Local.'
    : !settings.area
      ? 'Set your shopping area in Settings › Shop Local to find stores near you.'
      : summary.analyzedCents === 0
        ? 'Nothing to analyze in this period yet: add receipts, or import Amazon’s order history (Reports › Receipts).'
        : !status.searchReady
          ? 'Products are looked up with web search, which needs an Anthropic API key with credit (Settings › Shop Local).'
          : status.research.queued > 0
            ? `${status.research.queued} ${status.research.queued === 1 ? 'product is' : 'products are'} waiting to be looked up (at most ${status.month.limit} a month; ${status.month.lookups} used).`
            : null;

  const analyzed = summary.analyzedCents;
  const share = (cents: number) => (analyzed > 0 ? (cents / analyzed) * 100 : 0);
  const repeats = summary.products.filter((product) => product.best && product.yearly);

  return (
    <main className="flex flex-col gap-4">
      {header}

      {notice && (
        <div role="note" className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span className="mr-auto">{notice}</span>
          {!demo && (!settings.enabled || !settings.area || !status.searchReady) && <SecondaryButton onClick={onOpenSettings}>Open Settings</SecondaryButton>}
          {!demo && settings.enabled && settings.area && status.searchReady && status.research.queued > 0 && (
            <PrimaryButton disabled={page.busy} onClick={() => void page.runNow()}>
              Look up now
            </PrimaryButton>
          )}
        </div>
      )}
      {status.research.lastError && <p className="text-xs text-amber-700">Last lookup problem: {status.research.lastError}</p>}

      {page.comingUp.length > 0 && <ComingUpSection deals={page.comingUp} busy={page.busy} onAddToList={page.addToList} />}

      {/* 1. Overview */}
      <section aria-label="Overview" className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <StatTile
          label="Spending analyzed"
          value={money.abs(analyzed)}
          note={summary.unitemizedCents > 0 ? `Plus ${money.abs(summary.unitemizedCents)} in store charges without an itemized receipt (not analyzed by product).` : 'Products on your receipts and Amazon orders.'}
        />
        <StatTile
          label="Potential local spending"
          value={money.abs(summary.potentialLocalCents)}
          note={`What you already spend that local stores could have — not extra spending, not a saving.${summary.confirmedLocalCents > 0 ? ` ${money.abs(summary.confirmedLocalCents)} of it at stores confirmed locally owned.` : ''}`}
        />
        <StatTile label="Products available locally" value={String(summary.productsMatched)} note="Exact or strong matches, or the same product in another size." />
        <StatTile label="Local businesses" value={String(summary.businesses)} note="With a match for something you buy." />
        <StatTile
          label="If bought locally"
          value={summary.savings.comparedProducts === 0 ? '—' : summary.savings.netCents >= 0 ? `Save ${money.abs(summary.savings.netCents)}` : `${money.abs(summary.savings.netCents)} more`}
          note={
            summary.savings.comparedProducts === 0
              ? 'No checked local prices to compare yet.'
              : `${money.abs(summary.savings.savingsCents)} less on some, ${money.abs(summary.savings.extraCostCents)} more on others — ${summary.savings.comparedProducts} ${summary.savings.comparedProducts === 1 ? 'product' : 'products'} with a checked price, for what you bought in the period.`
          }
        />
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Opportunity score</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">
            {summary.score.total}
            <span className="text-sm font-normal text-slate-500"> / 100</span>
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            How much room there is to shop locally — not how much you do. You buy {money.percent(summary.actualLocalPercent)} locally now.{' '}
            <button type="button" className="text-indigo-700 underline" aria-expanded={scoreOpen} onClick={() => setScoreOpen((shown) => !shown)}>
              How it’s worked out
            </button>
          </p>
          {scoreOpen && (
            <dl aria-label="Opportunity score parts" className="mt-2 flex flex-col gap-1 text-xs text-slate-600">
              {summary.score.parts.map((part) => (
                <div key={part.id}>
                  <dt className="font-medium text-slate-800">
                    {part.label}: {part.points} of {part.max}
                  </dt>
                  <dd>{part.explanation}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </section>

      {/* 2. Spending split */}
      <Card title={`${money.percent(summary.coveragePercent)} of your analyzed spending has local alternatives`}>
        <div className="flex h-4 w-full overflow-hidden rounded" role="img" aria-label={`Bought locally ${money.abs(summary.split.actualLocalCents)}, with a local alternative ${money.abs(summary.split.withAlternativeCents)}, without one yet ${money.abs(summary.split.withoutAlternativeCents)}`}>
          <div style={{ width: `${share(summary.split.actualLocalCents)}%`, backgroundColor: SPLIT_COLORS.actual }} />
          <div style={{ width: `${share(summary.split.withAlternativeCents)}%`, backgroundColor: SPLIT_COLORS.alternative }} />
          <div style={{ width: `${share(summary.split.withoutAlternativeCents)}%`, backgroundColor: SPLIT_COLORS.none }} />
        </div>
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
          <li><span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ backgroundColor: SPLIT_COLORS.actual }} />Bought locally {money.abs(summary.split.actualLocalCents)}</li>
          <li><span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ backgroundColor: SPLIT_COLORS.alternative }} />Has a local alternative {money.abs(summary.split.withAlternativeCents)}</li>
          <li><span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ backgroundColor: SPLIT_COLORS.none }} />No local alternative found {money.abs(summary.split.withoutAlternativeCents)}</li>
        </ul>
        <p className="mt-2 text-xs text-slate-500">Only purchases with an itemized receipt or Amazon order count here; store charges without one aren’t broken down by product.</p>
        <div className="relative overflow-x-auto">
        <table className="mt-3 w-full text-sm">
          <caption className="sr-only">Where it was bought</caption>
          <thead>
            <tr className="text-left text-xs text-slate-500">
              <th className="py-1 pr-3 font-medium">Where it was bought</th>
              <th className="py-1 pl-3 text-right font-medium">Spent</th>
              <th className="py-1 pl-3 text-right font-medium">Of which has a local alternative</th>
            </tr>
          </thead>
          <tbody>
            {summary.breakdown.map((row) => (
              <tr key={row.kind} className="border-t border-slate-100">
                <td className="py-1 pr-3">
                  <button type="button" className="text-indigo-700 underline" onClick={() => page.setRetailer(page.retailer === row.kind ? null : (row.kind as RetailerKind))}>
                    {RETAILER_LABEL[row.kind]}
                  </button>
                </td>
                <td className="py-1 pl-3 text-right tabular-nums">{money.abs(row.cents)}</td>
                <td className="py-1 pl-3 text-right tabular-nums">{money.abs(row.withAlternativeCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </Card>

      {/* 3. Best opportunities */}
      <Card title="Your best opportunities">
        <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
          <TextInput aria-label="Search products" placeholder="Search products or stores" className="!w-56" value={page.query} onChange={(e) => page.setQuery(e.target.value)} />
          <SelectInput aria-label="Sort by" className="!w-48" value={page.sort} onChange={(e) => page.setSort(e.target.value as OpportunitySort)}>
            {SORTS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </SelectInput>
          <SelectInput aria-label="Category" className="!w-44" value={page.category} onChange={(e) => page.setCategory(e.target.value)}>
            <option value="">All categories</option>
            {page.categories.map((category) => (
              <option key={category} value={category}>
                {category}
              </option>
            ))}
          </SelectInput>
          <label className="flex items-center gap-1.5 text-xs text-slate-600">
            <input type="checkbox" checked={page.exactOnly} onChange={(e) => page.setExactOnly(e.target.checked)} />
            Exact matches only
          </label>
          <label className="flex items-center gap-1.5 text-xs text-slate-600">
            <input type="checkbox" checked={page.withoutMatch} onChange={(e) => page.setWithoutMatch(e.target.checked)} />
            Show products without a local match
          </label>
          <label className="flex items-center gap-1.5 text-xs text-slate-600">
            <input type="checkbox" checked={page.showDismissed} onChange={(e) => page.setShowDismissed(e.target.checked)} />
            Show ones you’re not interested in
          </label>
          {page.retailer && (
            <SecondaryButton onClick={() => page.setRetailer(null)} aria-label={`Show all, not just ${RETAILER_LABEL[page.retailer]}`}>
              Bought at {RETAILER_LABEL[page.retailer]} ✕
            </SecondaryButton>
          )}
        </div>
        {page.shown.length === 0 ? (
          <p className="text-sm text-slate-500">{summary.productsMatched === 0 ? 'No local matches yet.' : 'Nothing matches those filters.'}</p>
        ) : (
          <ul aria-label="Products" className="flex flex-col gap-2">
            {page.shown.map((product) => (
              <OpportunityCard
                key={product.productId}
                product={product}
                busy={page.busy}
                canLookUp={Boolean(settings.enabled && settings.area && status.searchReady)}
                listings={page.listings}
                onLookUp={page.lookUp}
                onAddToList={page.addToList}
                onFeedback={page.feedback}
                onFlag={page.flag}
              />
            ))}
          </ul>
        )}
      </Card>

      {page.list && <ShoppingListSection list={page.list} busy={page.busy} onBought={page.markBought} onRemove={page.removeFromList} onAnswer={page.answer} />}

      {/* 4. Repeat purchases */}
      <Card title="Your repeat purchases with local options">
        {repeats.length === 0 ? (
          <p className="text-sm text-slate-500">Nothing yet: a year of something needs at least three purchases spread over two months or more.</p>
        ) : (
          <div className="relative overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Repeat purchases with local options</caption>
            <thead>
              <tr className="text-left text-xs text-slate-500">
                <th className="py-1 pr-3 font-medium">Product</th>
                <th className="py-1 pl-3 text-right font-medium">A year (estimate)</th>
                <th className="py-1 pr-3 font-medium">Local store</th>
                <th className="py-1 pl-3 text-right font-medium">A year’s difference</th>
              </tr>
            </thead>
            <tbody>
              {repeats.map((product) => (
                <tr key={product.productId} className="border-t border-slate-100">
                  <td className="py-1 pr-3">{product.name}</td>
                  <td className="py-1 pl-3 text-right tabular-nums">{money.abs(product.yearly!.spendCents)}</td>
                  <td className="py-1 pr-3">{product.best!.storeName}</td>
                  <td className="py-1 pl-3 text-right">{product.yearly!.differenceCents === undefined ? <span className="text-slate-400">no checked price</span> : <Difference cents={product.yearly!.differenceCents} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </Card>

      {/* 5. Local businesses */}
      <Card title="Local businesses near you">
        {page.businesses.length === 0 ? (
          <p className="text-sm text-slate-500">None with a match for something you buy yet.</p>
        ) : (
          <ul aria-label="Local businesses" className="flex flex-col gap-2 text-sm">
            {page.businesses.map((business) => (
              <li key={business.id} className="flex flex-wrap items-start gap-x-4 gap-y-1 rounded-lg border border-slate-100 p-2">
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-slate-900">{business.name}</p>
                  <p className="text-xs text-slate-500">
                    {business.miles !== undefined && `${business.miles} mi · `}
                    {business.address && `${business.address} · `}
                    {OWNERSHIP_LABEL[business.ownership]}
                    {business.ownershipDetail && ` — ${business.ownershipDetail}`}
                  </p>
                  <p className="text-xs text-slate-600">
                    {business.products} of your products ({business.pricedProducts} with a checked price) · {money.abs(business.yearCents)} on them in the last year
                  </p>
                  <p className="flex gap-3 text-xs">
                    {business.website && (
                      <a href={business.website} target="_blank" rel="noreferrer" className="text-indigo-700 underline">
                        Website
                      </a>
                    )}
                    <a href={mapLink(business.lat, business.lon)} target="_blank" rel="noreferrer" className="text-indigo-700 underline">
                      Map
                    </a>
                  </p>
                </div>
                <SelectInput
                  aria-label={`Who owns ${business.name}?`}
                  className="!w-48"
                  value={business.ownership}
                  disabled={page.busy}
                  onChange={(e) => void page.setOwnership(business.id, e.target.value as StoreOwnership)}
                >
                  {OWNERSHIPS.map((ownership) => (
                    <option key={ownership} value={ownership}>
                      {OWNERSHIP_LABEL[ownership]}
                    </option>
                  ))}
                </SelectInput>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {/* 6. Progress */}
      <Card title="Your local shopping, month by month">
        <p className="mb-2 text-xs text-slate-500">
          Bought locally is what you actually spent at stores with local evidence; with a local alternative uses today’s listings. Estimates and actual spending are never mixed.
        </p>
        {page.list && page.list.actedOn.count > 0 && (
          <p className="mb-2 text-sm text-emerald-700">
            Acted on this past year: {page.list.actedOn.count} {page.list.actedOn.count === 1 ? 'item' : 'items'} from your list bought locally
            {page.list.actedOn.cents > 0 && ` (${money.abs(page.list.actedOn.cents)} in charges you confirmed)`}.
          </p>
        )}
        <div className="relative overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">Local shopping by month</caption>
          <thead>
            <tr className="text-left text-xs text-slate-500">
              <th className="py-1 pr-3 font-medium">Month</th>
              <th className="py-1 pl-3 text-right font-medium">Analyzed</th>
              <th className="py-1 pl-3 text-right font-medium">With a local alternative</th>
              <th className="py-1 pl-3 text-right font-medium">Bought locally</th>
            </tr>
          </thead>
          <tbody>
            {page.trend
              .filter((month) => month.analyzedCents > 0)
              .map((month) => (
                <tr key={month.month} className="border-t border-slate-100">
                  <td className="py-1 pr-3">{month.month}</td>
                  <td className="py-1 pl-3 text-right tabular-nums">{money.abs(month.analyzedCents)}</td>
                  <td className="py-1 pl-3 text-right tabular-nums">{money.abs(month.potentialLocalCents)}</td>
                  <td className="py-1 pl-3 text-right tabular-nums">{money.abs(month.actualLocalCents)}</td>
                </tr>
              ))}
          </tbody>
        </table>
        </div>
      </Card>
    </main>
  );
}
