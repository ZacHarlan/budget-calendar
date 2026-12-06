import { useState } from 'react';
import type { Product, ProductChanges, Receipt, SizeUnit } from '../../types';
import { type ReceiptCandidate, type ReceiptPeriod, useReceipts } from '../../hooks/useReceipts';
import { formatShortDate } from '../../services/dateUtils';
import { Bar, Card, SPENDING_COLOR } from '../ui/dataDisplay';
import { useMoney } from '../ui/useMoney';
import { SecondaryButton, SelectInput } from '../ui/formControls';
import { AmazonImport } from './AmazonImport';
import { ProductEditor, productSummary } from './ProductEditor';

const PERIODS: { id: ReceiptPeriod; label: string }[] = [
  { id: 'this-month', label: 'This month' },
  { id: 'last-month', label: 'Last month' },
  { id: 'last-90', label: 'Last 90 days' },
  { id: 'all', label: 'All receipts' },
];

const since = (iso: string) => {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  return minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`;
};

/**
 * Receipts added here (a button, or dropped on the page — any computer) or
 * saved to the synced folder (on a Mac), read automatically: what was bought,
 * item by item, matched to the bank charge — and what that says about where
 * the money goes, by item category. Each product line is linked to a product
 * (the same thing bought again is one product), which the user can rename,
 * merge or split.
 */
export function ReceiptsPage({ onOpenSettings }: { onOpenSettings?: () => void } = {}) {
  const money = useMoney();
  const {
    overview,
    error,
    busy,
    period,
    setPeriod,
    spending,
    imageUrl,
    checkNow,
    retry,
    link,
    hide,
    candidates,
    addPictures,
    added,
    products,
    productsById,
    renameProduct,
    mergeProduct,
    splitLine,
    sizeUnits,
  } = useReceipts();
  const repeated = products.filter((product) => product.purchaseCount > 1);
  const [dragging, setDragging] = useState(false);
  const [amazonOpen, setAmazonOpen] = useState(false);
  const status = overview?.status;
  const receipts = overview?.receipts ?? [];
  const scale = Math.max(1, ...(spending?.byCategory ?? []).map((row) => row.cents));

  return (
    <main
      className={`flex flex-col gap-4 rounded-xl ${dragging ? 'outline-dashed outline-2 outline-indigo-400' : ''}`}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) setDragging(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        const files = Array.from(event.dataTransfer.files);
        if (files.length > 0) void addPictures(files);
      }}
    >
      <div className="flex flex-wrap items-start gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="mr-auto min-w-0">
          <h1 className="text-base font-semibold text-slate-900">Receipts</h1>
          <p className="text-xs text-slate-500">
            Add photos or screenshots of receipts — or drop them on this page (iPhone HEIC photos are fine, up to 20 at a time). Each is read once:
            the store, the items and what each is for, matched to the bank charge.
            {status?.folderAvailable && (
              <>
                {' '}
                On a Mac you can also save them to <strong className="font-medium text-slate-700">{status.folder}</strong> (on the iPhone: Files ›
                iCloud Drive › Receipts › Scan Documents); it&apos;s checked every few minutes.
                {status.lastScanAt ? ` Last checked ${since(status.lastScanAt)}.` : ''}
                {status.waiting > 0 ? ` ${status.waiting} waiting (still downloading from iCloud, or next in line).` : ''}
              </>
            )}
          </p>
        </div>
        <label className={`cursor-pointer rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 ${busy ? 'pointer-events-none opacity-60' : ''}`}>
          {busy ? 'Working…' : 'Add receipts'}
          <input
            type="file"
            multiple
            aria-label="Receipt pictures"
            accept="image/*,.heic,.heif"
            className="sr-only"
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = '';
              if (files.length > 0) void addPictures(files);
            }}
          />
        </label>
        <SecondaryButton onClick={() => setAmazonOpen((shown) => !shown)} aria-expanded={amazonOpen}>
          Import Amazon orders
        </SecondaryButton>
        {status?.folderAvailable && (
          <SecondaryButton onClick={() => void checkNow()} disabled={busy}>
            Check folder now
          </SecondaryButton>
        )}
      </div>
      {amazonOpen && <AmazonImport />}

      {added && (
        <p role="status" className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700">
          {added}
        </p>
      )}
      {status?.folderAvailable && !status.readable && status.problem && (
        <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {status.problem}
        </p>
      )}
      {status && !status.aiConfigured && (
        <p role="note" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span>Receipts are read by the AI, so connect an AI service first.</span>
          {onOpenSettings && (
            <button type="button" onClick={onOpenSettings} className="font-semibold underline">
              Set up AI
            </button>
          )}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-rose-600">
          {error}
        </p>
      )}

      {spending && spending.receiptCount > 0 && (
        <Card title={`What your receipts say you bought — ${money.abs(spending.totalCents)} on ${spending.receiptCount} ${spending.receiptCount === 1 ? 'receipt' : 'receipts'}`}>
          <div className="mb-3 w-44">
            <SelectInput aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value as ReceiptPeriod)}>
              {PERIODS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </SelectInput>
          </div>
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <ul aria-label="By item category" className="flex flex-col gap-1.5">
              {spending.byCategory.map((row) => (
                <li key={row.category} className="grid grid-cols-[9rem_1fr_6rem] items-center gap-2 text-sm">
                  <span className="truncate text-slate-700">{row.category}</span>
                  <Bar fraction={Math.max(0, row.cents) / scale} color={SPENDING_COLOR} label={`${row.category}: ${money.abs(row.cents)}`} />
                  <span className="text-right tabular-nums text-slate-900">{money.cents(row.cents)}</span>
                </li>
              ))}
            </ul>
            <div>
              <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Most spent on</p>
              <ol className="flex flex-col gap-1 text-sm">
                {spending.topItems.slice(0, 10).map((item) => (
                  <li key={item.description} className="flex justify-between gap-2">
                    <span className="truncate text-slate-700">
                      {item.description}
                      {item.count > 1 && <span className="text-xs text-slate-500"> ×{item.count}</span>}
                    </span>
                    <span className="tabular-nums text-slate-900">{money.cents(item.cents)}</span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </Card>
      )}

      {repeated.length > 0 && (
        <Card title={`Bought more than once — ${repeated.length} ${repeated.length === 1 ? 'product' : 'products'}`}>
          <ul aria-label="Bought more than once" className="flex flex-col gap-1 text-sm">
            {repeated.slice(0, 12).map((product) => (
              <li key={product.id} className="flex justify-between gap-2">
                <span className="truncate text-slate-700">{productSummary(product)}</span>
                <span className="shrink-0 text-xs text-slate-500">
                  ×{product.purchaseCount}
                  {product.lastBought && ` · last ${formatShortDate(product.lastBought)}`}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {receipts.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500">
          No receipts yet. Add pictures of receipts, or import Amazon&apos;s order history.
        </p>
      ) : (
        <ul aria-label="Receipts" className="flex flex-col gap-2">
          {receipts.map((receipt) => (
            <ReceiptRow
              key={receipt.id}
              receipt={receipt}
              imageUrl={imageUrl(receipt.id)}
              busy={busy}
              onRetry={retry}
              onLink={link}
              onHide={hide}
              candidates={candidates}
              products={products}
              productsById={productsById}
              sizeUnits={sizeUnits}
              onRenameProduct={renameProduct}
              onMergeProduct={mergeProduct}
              onSplitLine={splitLine}
            />
          ))}
        </ul>
      )}
    </main>
  );
}

function ReceiptRow({
  receipt,
  imageUrl,
  busy,
  onRetry,
  onLink,
  onHide,
  candidates,
  products,
  productsById,
  sizeUnits,
  onRenameProduct,
  onMergeProduct,
  onSplitLine,
}: {
  receipt: Receipt;
  imageUrl: string;
  busy: boolean;
  onRetry: (id: number) => Promise<void>;
  onLink: (id: number, transactionId: number | null) => Promise<void>;
  onHide: (id: number) => Promise<void>;
  candidates: (id: number) => Promise<ReceiptCandidate[]>;
  products: Product[];
  productsById: Map<number, Product>;
  sizeUnits: readonly SizeUnit[];
  onRenameProduct: (id: number, changes: ProductChanges) => Promise<void>;
  onMergeProduct: (id: number, into: number) => Promise<void>;
  onSplitLine: (receiptId: number, line: number) => Promise<void>;
}) {
  const money = useMoney();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  // Read before products were recognized: nothing on it says what was bought.
  const readBeforeProducts = receipt.source === 'picture' && receipt.status === 'read' && receipt.items.length > 0 && receipt.items.every((item) => !item.product);
  const [choices, setChoices] = useState<ReceiptCandidate[] | null>(null);
  const title = receipt.merchant ?? receipt.sourceFile;

  return (
    <li className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-center gap-3">
        {receipt.source === 'amazon' ? (
          // An imported order has no picture.
          <span aria-hidden className="flex h-14 w-14 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-[10px] font-semibold text-slate-500">
            Amazon
          </span>
        ) : (
          <a href={imageUrl} target="_blank" rel="noreferrer" aria-label={`Open the picture of ${title}`}>
            <img src={imageUrl} alt="" loading="lazy" className="h-14 w-14 rounded-md border border-slate-200 object-cover" />
          </a>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-slate-900">{title}</p>
          <p className="text-xs text-slate-500">
            {receipt.date ? formatShortDate(receipt.date) : 'date unreadable'}
            {receipt.source === 'amazon' && ` · ${receipt.sourceFile.replace(/^Amazon /, '')}`}
            {receipt.status === 'read' && ` · ${receipt.items.length} ${receipt.items.length === 1 ? 'item' : 'items'}`}
            {receipt.status === 'reading' && ' · reading…'}
            {receipt.status === 'not-a-receipt' && ' · not a receipt'}
          </p>
          {receipt.status === 'read' && (
            <p className="text-xs text-slate-500">
              {receipt.transaction
                ? `Matches ${receipt.transaction.description} ${money.cents(receipt.transaction.amountCents)} on ${formatShortDate(receipt.transaction.date)}${receipt.transaction.matchSource === 'user' ? ' (chosen by you)' : ''}`
                : 'Not matched to a bank charge yet'}
            </p>
          )}
          {receipt.status === 'error' && receipt.error && <p className="text-xs text-rose-600">{receipt.error}</p>}
        </div>
        {receipt.totalCents !== undefined && <span className="tabular-nums text-sm font-semibold text-slate-900">{money.abs(receipt.totalCents)}</span>}
        <div className="flex flex-wrap gap-1">
          {receipt.status === 'read' && (
            <SecondaryButton onClick={() => setOpen((value) => !value)} aria-expanded={open}>
              {open ? 'Hide items' : 'Items'}
            </SecondaryButton>
          )}
          {receipt.status === 'read' && (
            <SecondaryButton onClick={async () => setChoices(choices ? null : await candidates(receipt.id))} disabled={busy}>
              {receipt.transaction ? 'Change match' : 'Match…'}
            </SecondaryButton>
          )}
          {receipt.source === 'picture' && (receipt.status === 'error' || receipt.status === 'not-a-receipt' || (receipt.confidence ?? 1) < 0.6) && (
            <SecondaryButton onClick={() => void onRetry(receipt.id)} disabled={busy}>
              Retry
            </SecondaryButton>
          )}
          <SecondaryButton onClick={() => void onHide(receipt.id)} disabled={busy} aria-label={`Remove ${title} from the list`}>
            Remove
          </SecondaryButton>
        </div>
      </div>

      {choices && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <SelectInput
            aria-label={`Bank charge for ${title}`}
            className="!w-auto"
            value={receipt.transaction?.id ?? ''}
            onChange={async (e) => {
              await onLink(receipt.id, e.target.value === '' ? null : Number(e.target.value));
              setChoices(null);
            }}
          >
            <option value="">None of these</option>
            {choices.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {formatShortDate(choice.date)} · {choice.merchant ?? choice.description} · {money.cents(choice.amountCents)}
              </option>
            ))}
          </SelectInput>
        </div>
      )}

      {open && readBeforeProducts && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
          <span>This receipt was read before the app recognized products. Reading it again finds them (one AI read).</span>
          <SecondaryButton onClick={() => void onRetry(receipt.id)} disabled={busy}>
            Read again
          </SecondaryButton>
        </div>
      )}
      {open && (
        <div className="relative overflow-x-auto">
        <table className="mt-3 w-full text-sm">
          <tbody>
            {receipt.items.map((item, i) => {
              const product = item.productId === undefined ? undefined : productsById.get(item.productId);
              return (
                <tr key={i} className="border-t border-slate-100 align-top">
                  <td className="py-1 pr-2 text-slate-800">
                    {item.description}
                    {item.quantity && item.quantity !== 1 ? <span className="text-xs text-slate-500"> ×{item.quantity}</span> : null}
                    {product && (
                      <span className="block text-xs text-slate-500">
                        {productSummary(product)}
                        {product.purchaseCount > 1 && ` · bought ${product.purchaseCount} times`}
                        {!product.editedByUser && (item.product?.confidence ?? 1) < 0.6 && ' · not sure'}{' '}
                        <button
                          type="button"
                          className="font-medium text-indigo-700 underline"
                          aria-label={`Edit the product for ${item.description}`}
                          onClick={() => setEditing(editing === i ? null : i)}
                        >
                          Edit
                        </button>
                      </span>
                    )}
                    {product && editing === i && (
                      <ProductEditor
                        product={product}
                        others={products.filter((other) => other.id !== product.id).sort((a, b) => a.name.localeCompare(b.name))}
                        sizeUnits={sizeUnits}
                        canSplit={product.purchaseCount > 1}
                        busy={busy}
                        onSave={(changes) => onRenameProduct(product.id, changes)}
                        onMerge={(into) => onMergeProduct(product.id, into)}
                        onSplit={() => onSplitLine(receipt.id, i)}
                        onClose={() => setEditing(null)}
                      />
                    )}
                  </td>
                  <td className="py-1 pr-2 text-xs text-slate-500">{item.category}</td>
                  <td className="py-1 text-right tabular-nums text-slate-900">{money.cents(item.amountCents)}</td>
                </tr>
              );
            })}
            {receipt.taxCents !== undefined && (
              <tr className="border-t border-slate-100 text-slate-500">
                <td className="py-1" colSpan={2}>
                  Tax
                </td>
                <td className="py-1 text-right tabular-nums">{money.cents(receipt.taxCents)}</td>
              </tr>
            )}
          </tbody>
        </table>
        </div>
      )}
    </li>
  );
}
