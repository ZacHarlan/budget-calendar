import { type KeyboardEvent, useState } from 'react';
import type { PriceTolerance, ShopLocalSettings as Settings, ShopLocalStatus } from '../../types';
import type { useShopLocal } from '../../hooks/useShopLocal';
import { formatShortDate } from '../../services/dateUtils';
import { Field, PrimaryButton, SecondaryButton, SelectInput, TextInput } from '../ui/formControls';

/**
 * Settings › Shop Local: local stores that sell what the household buys.
 * The choices are saved with the Settings form; Find (the area), the web
 * search key and "Look up now" act at once. What's sent, and what it costs,
 * is said here before anything is turned on. Find stores now and Look up now
 * say they're working and then what happened: the status line can read the
 * same before and after, so a click has to show for itself.
 */
export function ShopLocalSettings({
  value,
  onChange,
  shop,
  saveFirst,
}: {
  value: Settings;
  onChange: (next: Settings) => void;
  shop: ReturnType<typeof useShopLocal>;
  /** Saves the form when the section has unsaved changes (a lookup uses what's saved); false when it couldn't. */
  saveFirst: () => Promise<boolean>;
}) {
  const { status, error, busy, radiusChoices, tolerances, maxLookups } = shop;
  const [place, setPlace] = useState(value.area?.query ?? '');
  const [key, setKey] = useState('');
  const [working, setWorking] = useState<'stores' | 'lookups' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const set = (patch: Partial<Settings>) => onChange({ ...value, ...patch });

  /** Saves the form if needed, runs the action, and says what came of it (an error is shown on its own). */
  const act = async (which: 'stores' | 'lookups', action: () => Promise<ShopLocalStatus | null>, said: (after: ShopLocalStatus) => string | null) => {
    setNotice(null);
    setWorking(which);
    try {
      if (!(await saveFirst())) return;
      const after = await action();
      if (after) setNotice(said(after));
    } finally {
      setWorking(null);
    }
  };
  const findStores = () =>
    act('stores', shop.findStores, (after) => {
      if (after.stores.error) return null;
      const { near } = after.stores;
      const miles = after.settings.radiusMiles;
      return near === 0 ? `No stores came up within ${miles} miles. Try a wider distance.` : `Found ${near} ${near === 1 ? 'store' : 'stores'} within ${miles} miles.`;
    });
  // Said from what the run itself reports: the month's count includes failed lookups, and the last problem stays on screen.
  const lookUpNow = () =>
    act('lookups', shop.runNow, (after) => {
      const run = after.run;
      if (!run) return null;
      const said: string[] = [];
      if (run.lookedUp > 0) said.push(`Looked up ${run.lookedUp} ${run.lookedUp === 1 ? 'product' : 'products'}.`);
      if (run.failed > 0) said.push(run.failed === 1 ? "1 lookup didn't work. It's tried again tomorrow." : `${run.failed} lookups didn't work. They're tried again tomorrow.`);
      if (run.capReached && run.waiting > 0) {
        const limit = after.month.limit;
        said.push(`This month's ${limit} ${limit === 1 ? 'lookup is' : 'lookups are'} used up: ${run.waiting} more ${run.waiting === 1 ? 'waits' : 'wait'} for next month.`);
      } else if (run.waiting > 0 && said.length > 0) said.push(`${run.waiting} more ${run.waiting === 1 ? 'is' : 'are'} looked up in the next runs.`);
      return said.length > 0 ? said.join(' ') : 'Nothing was waiting to be looked up.';
    });
  const withoutProducts = status?.products.receiptsWithout ?? 0;

  const find = async () => {
    if (!place.trim() || busy) return;
    const area = await shop.locate(place.trim());
    if (area) set({ area });
  };
  /** Enter acts on its box; it must not submit (and close) the whole Settings form. */
  const onEnter = (action: () => void) => (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    action();
  };

  return (
    <fieldset className="flex flex-col gap-2 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
      <legend className="sr-only">Shop Local</legend>
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-0.5" checked={value.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        <span>
          <span className="font-medium text-slate-800">Find local stores that sell what you buy</span>
          <span className="block text-xs text-slate-500">
            Looks for stores near you that carry the products on your receipts and Amazon orders. Stores near you come from OpenStreetMap (free). Products
            are looked up with Claude&apos;s web search and an Anthropic API key, billed by Anthropic: $10 per 1,000 searches plus the model&apos;s use — a
            lookup is a few searches. What&apos;s sent: the product&apos;s name, brand, size and barcode, and your town and state. Never prices, dates, where
            you bought it, or anything about your accounts.
          </span>
        </span>
      </label>

      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1">
          <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">Shopping area</span>
          <TextInput aria-label="Shopping area" value={place} onChange={(e) => setPlace(e.target.value)} onKeyDown={onEnter(() => void find())} placeholder="Town and state, or ZIP" />
        </label>
        <SecondaryButton disabled={busy || !place.trim()} onClick={() => void find()}>
          Find
        </SecondaryButton>
      </div>
      {value.area && <p className="text-xs text-slate-600">Around {value.area.label}</p>}

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Field label="Within">
          <SelectInput value={value.radiusMiles} onChange={(e) => set({ radiusMiles: Number(e.target.value) })}>
            {radiusChoices.map((miles) => (
              <option key={miles} value={miles}>
                {miles} miles
              </option>
            ))}
          </SelectInput>
        </Field>
        <Field label="Local prices">
          <SelectInput value={value.priceTolerance} onChange={(e) => set({ priceTolerance: e.target.value as PriceTolerance })}>
            {tolerances.map((tolerance) => (
              <option key={tolerance.id} value={tolerance.id}>
                {tolerance.label}
              </option>
            ))}
          </SelectInput>
        </Field>
        <Field label="Lookups a month, at most">
          <TextInput
            inputMode="numeric"
            value={String(value.monthlyLookups)}
            onChange={(e) => {
              const lookups = Number(e.target.value.replace(/\D/g, '') || '0');
              set({ monthlyLookups: Math.min(maxLookups, lookups) });
            }}
          />
        </Field>
      </div>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={value.includeEquivalents} onChange={(e) => set({ includeEquivalents: e.target.checked })} />
        Show close alternatives too (apart from exact matches)
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={value.includeChains} onChange={(e) => set({ includeChains: e.target.checked })} />
        Include national chains
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={value.autoResearch} onChange={(e) => set({ autoResearch: e.target.checked })} />
        Look products up in the background (what you spend most on first)
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={value.emailDeals} onChange={(e) => set({ emailDeals: e.target.checked })} />
        Mention it in the daily email when something you buy regularly is coming up and cheaper locally
      </label>

      {status && !status.searchReady && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1">
            <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">Anthropic API key (for web search)</span>
            <TextInput type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} onKeyDown={onEnter(() => void shop.saveSearchKey(key.trim()).then((saved) => saved && setKey('')))} placeholder="sk-ant-…" />
          </label>
          <PrimaryButton disabled={busy || !key.trim()} onClick={() => void shop.saveSearchKey(key.trim()).then((saved) => saved && setKey(''))}>
            Save web search key
          </PrimaryButton>
          <span className="w-full text-xs text-slate-500">
            Amazon Bedrock can&apos;t search the web, so lookups need an Anthropic API key (console.anthropic.com › API keys). It stays on this computer; the
            rest of the app keeps using the AI service chosen above.
          </span>
        </div>
      )}

      {status && (
        <div className="flex flex-col gap-1 border-t border-slate-200 pt-2 text-xs text-slate-600">
          {status.searchReady && <p>Web search: ready (Anthropic API key saved).</p>}
          {status.stores.error ? (
            <p className="text-amber-700">{status.stores.error}</p>
          ) : (
            status.settings.area && (
              <p>
                {status.stores.near} {status.stores.near === 1 ? 'store' : 'stores'} within {status.settings.radiusMiles} miles
                {status.stores.fetchedAt && ` (looked up ${formatShortDate(status.stores.fetchedAt.slice(0, 10))})`}.
              </p>
            )
          )}
          <p>
            This month: {status.month.lookups} of {status.month.limit} lookups, {status.month.searches} web searches. Waiting {status.research.queued} · looked up{' '}
            {status.research.done} · failed {status.research.failed}
            {status.research.running && ' · running now'}.
          </p>
          {status.research.lastError && <p className="text-amber-700">Last problem: {status.research.lastError}</p>}
          {value.enabled && status.products.known === 0 && (
            <p>
              Nothing to look up yet. Products come from receipt pictures (Receipts › Add receipts) and Amazon orders (Receipts › Import Amazon orders).
              {withoutProducts > 0 &&
                (withoutProducts === 1
                  ? ' 1 receipt was read before products were kept: open it on the Receipts page and choose Read again (one AI read).'
                  : ` ${withoutProducts} receipts were read before products were kept: open each on the Receipts page and choose Read again (one AI read each).`)}
            </p>
          )}
          {value.enabled && value.area && (
            <div className="flex flex-wrap gap-2">
              <SecondaryButton disabled={busy || working !== null} onClick={() => void findStores()}>
                {working === 'stores' ? 'Finding stores…' : 'Find stores now'}
              </SecondaryButton>
              {status.searchReady && (
                <SecondaryButton disabled={busy || working !== null} onClick={() => void lookUpNow()}>
                  {working === 'lookups' ? 'Looking up…' : 'Look up now'}
                </SecondaryButton>
              )}
            </div>
          )}
          {notice && (
            <p role="status" className="font-medium text-slate-800">
              {notice}
            </p>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-rose-600">
          {error}
        </p>
      )}
    </fieldset>
  );
}
