import type { ImportBatch, OfxImportResult, OfxPreview } from '../types';
import { notifyDataChanged } from './changeBus';
import { apiRequest } from './http';

/** History from a bank's OFX export: looked at first (nothing written), then imported. */
export function previewOfx(text: string): Promise<OfxPreview> {
  return apiRequest('POST', 'import/ofx/preview', { text });
}

/** `choices`: which account each statement (by index) goes into; null skips it. */
export async function importOfx(text: string, choices: Record<number, number | 'new' | null>, fileName?: string): Promise<OfxImportResult> {
  const result = await apiRequest<OfxImportResult>('POST', 'import/ofx/commit', { text, choices, fileName });
  notifyDataChanged();
  return result;
}

/** Every import still in the data, newest first. */
export async function listImportBatches(): Promise<ImportBatch[]> {
  return (await apiRequest<{ batches: ImportBatch[] }>('GET', 'import/batches')).batches;
}

/** Undoes imports: their transactions are removed. */
export async function removeImportBatches(ids: number[]): Promise<number> {
  const { removed } = await apiRequest<{ removed: number }>('POST', 'import/batches/remove', { ids });
  notifyDataChanged();
  return removed;
}
