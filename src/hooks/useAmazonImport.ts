import { useCallback, useEffect, useState } from 'react';
import type { AmazonImportPreview, AmazonImportResult, AmazonShipment, ReceiptImport } from '../types';
import { AmazonFileError, parseAmazonOrders } from '../services/amazonOrders';
import { importAmazonOrders, listAmazonImports, previewAmazonImport, removeAmazonImports } from '../services/dataService';
import { readText } from './fileText';

/** What each receipt is: a shipment (Amazon's own file) or a whole order (a JSON export, which has no shipments). */
type Unit = 'shipment' | 'order';

type Stage =
  | { stage: 'idle' }
  | { stage: 'reading' }
  | {
      stage: 'preview';
      fileName: string;
      unit: Unit;
      shipments: AmazonShipment[];
      skipped: { cancelled: number; otherCurrency: number; unreadable: number };
      preview: AmazonImportPreview;
    }
  | { stage: 'importing' }
  | { stage: 'done'; unit: Unit; result: AmazonImportResult };

/**
 * Receipts › Import Amazon orders: the file — Amazon's order history CSV, or
 * a JSON export of Your Orders — is read HERE, in the page: only the order
 * ids, dates, item names, ASINs, prices and quantities go to the server
 * (addresses, recipients and the card in the file are never read). A preview first
 * (nothing written), then the import; each import can be undone.
 */
export function useAmazonImport(): {
  state: Stage;
  error: string | null;
  imports: ReceiptImport[];
  open: (file: File) => Promise<void>;
  confirm: () => Promise<void>;
  reset: () => void;
  undo: (id: number) => Promise<void>;
} {
  const [state, setState] = useState<Stage>({ stage: 'idle' });
  const [error, setError] = useState<string | null>(null);
  const [imports, setImports] = useState<ReceiptImport[]>([]);

  const refresh = useCallback(() => listAmazonImports().then(setImports, () => undefined), []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const open = useCallback(async (file: File) => {
    setError(null);
    setState({ stage: 'reading' });
    try {
      const { shipments, skipped } = parseAmazonOrders(await readText(file));
      if (shipments.length === 0) {
        setState({ stage: 'idle' });
        setError('No orders to import in that file.');
        return;
      }
      const unit: Unit = shipments.every((shipment) => shipment.wholeOrder) ? 'order' : 'shipment';
      setState({ stage: 'preview', fileName: file.name, unit, shipments, skipped, preview: await previewAmazonImport(shipments) });
    } catch (caught) {
      setState({ stage: 'idle' });
      setError(caught instanceof AmazonFileError || caught instanceof Error ? caught.message : 'That file could not be read.');
    }
  }, []);

  const confirm = useCallback(async () => {
    if (state.stage !== 'preview') return;
    const { shipments, fileName, unit } = state;
    setError(null);
    setState({ stage: 'importing' });
    try {
      setState({ stage: 'done', unit, result: await importAmazonOrders(shipments, fileName) });
      await refresh();
    } catch (caught) {
      setState({ stage: 'idle' });
      setError(caught instanceof Error ? caught.message : 'The import did not work.');
    }
  }, [state, refresh]);

  const undo = useCallback(
    async (id: number) => {
      setError(null);
      try {
        await removeAmazonImports([id]);
        await refresh();
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'That import could not be undone.');
      }
    },
    [refresh],
  );

  return { state, error, imports, open, confirm, reset: () => setState({ stage: 'idle' }), undo };
}
