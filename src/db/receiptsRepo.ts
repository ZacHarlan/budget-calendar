import type { ProductChanges, Receipt, ReceiptsOverview } from '../types';
import { apiRequest, datasetQuery } from './http';

/**
 * Receipts read from the synced folder. Listing is free; a check reads only
 * pictures not seen before, and Retry reads one again — both on the server.
 */

export function getReceipts(): Promise<ReceiptsOverview> {
  return apiRequest('GET', 'receipts');
}

/** Looks in the folder now (what the scheduler does every few minutes). */
export function checkReceiptsFolder(): Promise<ReceiptsOverview> {
  return apiRequest('POST', 'receipts/scan');
}

export function retryReceipt(id: number): Promise<Receipt> {
  return apiRequest('POST', `receipts/${id}/retry`);
}

/** Which bank transaction it is — or none (null). */
export function linkReceipt(id: number, transactionId: number | null): Promise<Receipt> {
  return apiRequest('POST', `receipts/${id}/link`, { transactionId });
}

export async function hideReceipt(id: number): Promise<void> {
  await apiRequest('POST', `receipts/${id}/hide`);
}

/** The user's name and details for a product (kept, whatever later receipts say). */
export async function updateProduct(id: number, changes: ProductChanges): Promise<void> {
  await apiRequest('POST', `products/${id}`, changes);
}

/** "Same product as…": every purchase of `id` becomes `into`'s. */
export async function mergeProducts(id: number, into: number): Promise<void> {
  await apiRequest('POST', `products/${id}/merge`, { into });
}

/** "Not this product": a receipt line becomes a product of its own. */
export async function splitReceiptLine(receiptId: number, line: number): Promise<void> {
  await apiRequest('POST', `receipts/${receiptId}/lines/${line}/split`);
}

export interface ReceiptCandidate {
  id: number;
  accountId: number;
  date: string;
  description: string;
  merchant?: string;
  amountCents: number;
}

export async function receiptCandidates(id: number): Promise<ReceiptCandidate[]> {
  return (await apiRequest<{ candidates: ReceiptCandidate[] }>('GET', `receipts/${id}/candidates`)).candidates;
}

/** Where the picture is served (an <img> source, same origin — not a fetch). */
export const receiptImageUrl = (id: number): string => `/api/receipts/${id}/image${datasetQuery()}`;

/** A picture's bytes as base64, for JSON (in slices: a whole photo would overflow the call stack). */
async function base64Of(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

/** Receipts › Add receipts: pictures the page made ready (JPEGs, with each original's SHA-256); read on the server in the background. */
export async function uploadReceipts(pictures: { name: string; jpeg: Blob; hash: string }[]): Promise<{ added: number; known: number; overview: ReceiptsOverview }> {
  const sent = await Promise.all(pictures.map(async (picture) => ({ name: picture.name, hash: picture.hash, jpeg: await base64Of(picture.jpeg) })));
  return apiRequest('POST', 'receipts/upload', { pictures: sent });
}
