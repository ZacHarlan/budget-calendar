import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ISODate, Product, ProductChanges, ReceiptsOverview, SizeUnit } from '../types';
import {
  checkReceiptsFolder,
  getReceipts,
  hideReceipt,
  linkReceipt,
  mergeProducts,
  receiptCandidates,
  receiptImageUrl,
  retryReceipt,
  splitReceiptLine,
  updateProduct,
  uploadReceipts,
  type ReceiptCandidate,
} from '../services/dataService';
import { addDaysISO, addMonthsISO, monthEndISO, monthStartISO, todayISO } from '../services/dateUtils';
import { prepareReceiptPictures, toReceiptJpeg } from '../services/receiptPictures';
import { SIZE_UNITS } from '../services/products';
import { MAX_UPLOAD_PICTURES, type ReceiptSpending, receiptSpending } from '../services/receipts';
import { useDataVersion } from './useDataVersion';

/** How often to look again while receipts are being read. */
const READING_POLL_MS = 2_000;

export type ReceiptPeriod = 'this-month' | 'last-month' | 'last-90' | 'all';

const periodRange = (period: ReceiptPeriod, today: ISODate): [ISODate, ISODate] => {
  switch (period) {
    case 'this-month':
      return [monthStartISO(today), today];
    case 'last-month': {
      const start = addMonthsISO(monthStartISO(today), -1);
      return [start, monthEndISO(start)];
    }
    case 'last-90':
      return [addDaysISO(today, -89), today];
    case 'all':
      return ['0000-01-01', '9999-12-31'];
  }
};

/**
 * The Receipts page: what the folder held and what was read off it, spending
 * by item category for a period, and the few things a person does with a
 * receipt (check now, retry, say which charge it is, hide). Reading the list
 * never calls the model; Check now reads only pictures not seen before.
 */
export function useReceipts(): {
  overview: ReceiptsOverview | null;
  error: string | null;
  busy: boolean;
  period: ReceiptPeriod;
  setPeriod: (period: ReceiptPeriod) => void;
  spending: ReceiptSpending | null;
  imageUrl: (id: number) => string;
  checkNow: () => Promise<void>;
  retry: (id: number) => Promise<void>;
  link: (id: number, transactionId: number | null) => Promise<void>;
  hide: (id: number) => Promise<void>;
  candidates: (id: number) => Promise<ReceiptCandidate[]>;
  /** Receipts › Add receipts (button or drop): up to MAX_UPLOAD_PICTURES files, made ready in the page, then read on the server. */
  addPictures: (files: File[]) => Promise<void>;
  /** What the last add did, said plainly. */
  added: string | null;
  /** Products bought on these receipts, most often first; `productsById` finds a line's. */
  products: Product[];
  productsById: Map<number, Product>;
  /** The user's corrections (never a model call). */
  renameProduct: (id: number, changes: ProductChanges) => Promise<void>;
  mergeProduct: (id: number, into: number) => Promise<void>;
  splitLine: (receiptId: number, line: number) => Promise<void>;
  /** The units a size can be given in. */
  sizeUnits: readonly SizeUnit[];
} {
  const [overview, setOverview] = useState<ReceiptsOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [period, setPeriod] = useState<ReceiptPeriod>('last-90');
  const [added, setAdded] = useState<string | null>(null);
  // An import (Amazon's orders) or a sync changes what's here: look again.
  const version = useDataVersion();

  // While any receipt is being read (an upload, a folder check), look again every couple of seconds.
  const reading = overview?.receipts.some((receipt) => receipt.status === 'reading') ?? false;
  useEffect(() => {
    if (!reading) return;
    const timer = setTimeout(() => void getReceipts().then(setOverview, () => undefined), READING_POLL_MS);
    return () => clearTimeout(timer);
  }, [overview, reading]);

  useEffect(() => {
    let alive = true;
    getReceipts().then(
      (next) => alive && setOverview(next),
      (caught: unknown) => alive && setError(caught instanceof Error ? caught.message : 'Could not load receipts.'),
    );
    return () => {
      alive = false;
    };
  }, [version]);

  const act = useCallback(async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      setOverview(await getReceipts());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  }, []);

  const products = useMemo(() => overview?.products ?? [], [overview]);
  const productsById = useMemo(() => new Map(products.map((product) => [product.id, product])), [products]);

  const spending = useMemo(() => {
    if (!overview) return null;
    const [from, to] = periodRange(period, todayISO());
    return receiptSpending(overview.receipts, from, to);
  }, [overview, period]);

  return {
    overview,
    error,
    busy,
    period,
    setPeriod,
    spending,
    imageUrl: receiptImageUrl,
    checkNow: () => act(checkReceiptsFolder),
    retry: (id) => act(() => retryReceipt(id)),
    link: (id, transactionId) => act(() => linkReceipt(id, transactionId)),
    hide: (id) => act(() => hideReceipt(id)),
    candidates: receiptCandidates,
    added,
    products,
    productsById,
    renameProduct: (id, changes) => act(() => updateProduct(id, changes)),
    mergeProduct: (id, into) => act(() => mergeProducts(id, into)),
    splitLine: (receiptId, line) => act(() => splitReceiptLine(receiptId, line)),
    sizeUnits: SIZE_UNITS,
    addPictures: async (files) => {
      setAdded(null);
      await act(async () => {
        const { ready, problems, leftOut } = await prepareReceiptPictures(files, toReceiptJpeg);
        const outcome = ready.length > 0 ? await uploadReceipts(ready) : null;
        const said = [
          ...(outcome ? [`${outcome.added} added${outcome.known ? `, ${outcome.known} already here` : ''}${outcome.added ? ' — reading now' : ''}.`] : []),
          ...problems,
          ...(leftOut > 0 ? [`${leftOut} more not added: at most ${MAX_UPLOAD_PICTURES} at a time.`] : []),
        ];
        setAdded(said.join(' '));
      });
    },
  };
}

export type { ReceiptCandidate };
