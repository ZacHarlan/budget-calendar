import { useState } from 'react';
import { useAmazonImport } from '../../hooks/useAmazonImport';
import { formatShortDate } from '../../services/dateUtils';
import { PrimaryButton, SecondaryButton } from '../ui/formControls';

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * Receipts › Import Amazon orders: Amazon's order history file (or a JSON
 * export of Your Orders), read in the page, previewed, imported as receipts
 * (one per shipment — per order from a JSON export) and matched to the card
 * charges; each import can be undone.
 */
export function AmazonImport() {
  const { state, error, imports, open, confirm, reset, undo } = useAmazonImport();
  const [undoing, setUndoing] = useState<number | null>(null);

  return (
    <section aria-label="Import Amazon orders" className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700">
      <p>
        Amazon purchases rarely come with a receipt, so import Amazon&apos;s order history instead: every item, its price and quantity. In your Amazon
        account, find <strong className="font-medium">Request Your Data</strong> and ask for <strong className="font-medium">Your Orders</strong>; Amazon
        emails a link, usually within a few days. Unzip the download and pick the order history file (<em>Order History.csv</em>, or{' '}
        <em>Retail.OrderHistory.1.csv</em>). A JSON file of your orders (from a tool that reads Amazon&apos;s Your Orders page) works too.
      </p>
      <p className="text-xs text-slate-500">
        The file is read on this page: only order numbers, dates, item names, prices and quantities are kept. The addresses, names and card in it are
        skipped and never leave the page. Importing the same file again adds nothing new, and an order already here from the other kind of file isn&apos;t
        added twice.
      </p>

      {(state.stage === 'idle' || state.stage === 'reading') && (
        <input
          type="file"
          aria-label="Amazon order history file"
          accept=".csv,text/csv,.json,application/json"
          disabled={state.stage === 'reading'}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void open(file);
          }}
          className="text-sm"
        />
      )}
      {state.stage === 'reading' && <p className="text-slate-500">Reading…</p>}

      {state.stage === 'preview' && (
        <div className="flex flex-col gap-2 rounded-lg bg-slate-50 p-3">
          <p role="status">
            <strong className="font-medium text-slate-900">{state.fileName}</strong>: {plural(state.preview.shipments, state.unit)} (
            {plural(state.preview.items, 'item')})
            {state.preview.from && state.preview.to && ` from ${formatShortDate(state.preview.from)} to ${formatShortDate(state.preview.to)}`} —{' '}
            {state.preview.newShipments === state.preview.shipments ? 'all new' : `${state.preview.newShipments} new, ${state.preview.shipments - state.preview.newShipments} already here`}.
          </p>
          {state.skipped.cancelled + state.skipped.otherCurrency + state.skipped.unreadable > 0 && (
            <p className="text-xs text-slate-500">
              Skipped:{' '}
              {[
                state.skipped.cancelled > 0 && `${plural(state.skipped.cancelled, 'cancelled item')}`,
                state.skipped.otherCurrency > 0 && `${plural(state.skipped.otherCurrency, 'item')} not in US dollars`,
                state.skipped.unreadable > 0 && `${plural(state.skipped.unreadable, 'row')} the app couldn't read`,
              ]
                .filter(Boolean)
                .join(', ')}
              .
            </p>
          )}
          <div className="flex gap-2">
            <PrimaryButton disabled={state.preview.newShipments === 0} onClick={() => void confirm()}>
              {state.preview.newShipments === 0 ? 'Nothing new' : `Import ${state.preview.newShipments}`}
            </PrimaryButton>
            <SecondaryButton onClick={reset}>Cancel</SecondaryButton>
          </div>
        </div>
      )}
      {state.stage === 'importing' && <p className="text-slate-500">Importing…</p>}
      {state.stage === 'done' && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-emerald-700">
            Added {plural(state.result.added, state.unit)} ({plural(state.result.items, 'item')}); {state.result.matched} matched to card charges
            {state.result.alreadyThere > 0 && `; ${state.result.alreadyThere} were already here`}.
          </p>
          <SecondaryButton onClick={reset}>Import another file</SecondaryButton>
        </div>
      )}
      {error && (
        <p role="alert" className="text-rose-600">
          {error}
        </p>
      )}

      {imports.length > 0 && (
        <ul aria-label="Amazon imports" className="flex flex-col gap-1 border-t border-slate-100 pt-2 text-xs text-slate-600">
          {imports.map((batch) => (
            <li key={batch.id} className="flex flex-wrap items-center gap-2">
              <span className="mr-auto">
                {batch.fileName ?? 'Amazon orders'} — {plural(batch.receipts, 'receipt')}
                {batch.from && batch.to && `, ${formatShortDate(batch.from)} to ${formatShortDate(batch.to)}`}
              </span>
              {undoing === batch.id ? (
                <>
                  <span>Remove these {plural(batch.receipts, 'receipt')}?</span>
                  <SecondaryButton
                    onClick={async () => {
                      await undo(batch.id);
                      setUndoing(null);
                    }}
                  >
                    Remove
                  </SecondaryButton>
                  <SecondaryButton onClick={() => setUndoing(null)}>Keep</SecondaryButton>
                </>
              ) : (
                <SecondaryButton onClick={() => setUndoing(batch.id)} aria-label={`Undo the import of ${batch.fileName ?? 'Amazon orders'}`}>
                  Undo
                </SecondaryButton>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
