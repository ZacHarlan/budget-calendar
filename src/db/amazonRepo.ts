import type { AmazonImportPreview, AmazonImportResult, AmazonShipment, ReceiptImport } from '../types';
import { apiRequest } from './http';
import { notifyDataChanged } from './changeBus';

/**
 * Amazon's order history, as the page read it (order ids, dates, item names,
 * ASINs, prices, quantities — nothing else from the file is ever sent).
 */

export function previewAmazonImport(shipments: AmazonShipment[]): Promise<AmazonImportPreview> {
  return apiRequest('POST', 'import/amazon/preview', { shipments });
}

export async function importAmazonOrders(shipments: AmazonShipment[], fileName: string): Promise<AmazonImportResult> {
  const result = await apiRequest<AmazonImportResult>('POST', 'import/amazon/commit', { shipments, fileName });
  notifyDataChanged();
  return result;
}

export async function listAmazonImports(): Promise<ReceiptImport[]> {
  return (await apiRequest<{ imports: ReceiptImport[] }>('GET', 'import/amazon')).imports;
}

export async function removeAmazonImports(ids: number[]): Promise<void> {
  await apiRequest('POST', 'import/amazon/remove', { ids });
  notifyDataChanged();
}
