import type {
  SimplefinLinkChoice,
  SimplefinPreview,
  SimplefinStatus,
  SimplefinSyncResult,
} from '../types';
import { apiRequest } from './http';
import { notifyDataChanged, notifySettingsChanged } from './changeBus';

/**
 * Bank sync endpoints. The server holds the SimpleFIN credentials and runs
 * the sync; the browser only picks targets and shows results.
 */

export function getSimplefinStatus(): Promise<SimplefinStatus> {
  return apiRequest('GET', 'simplefin/status');
}

/** Settings › Bank: the server claims the setup token at once (one SimpleFIN request) and keeps only the access URL. */
export async function connectBank(token: string): Promise<SimplefinStatus> {
  const status = await apiRequest<SimplefinStatus>('POST', 'simplefin/connection', { token });
  // Settings readers re-read (the bank notice under the header among them).
  notifySettingsChanged();
  return status;
}

/** Settings › Bank: forgets the connection here (revoking it at SimpleFIN is the person's step). */
export async function disconnectBank(): Promise<SimplefinStatus> {
  const status = await apiRequest<SimplefinStatus>('POST', 'simplefin/connection/remove');
  notifySettingsChanged();
  return status;
}

/**
 * Asks the server to fetch from the bank: spends ONE of SimpleFIN's ~24
 * daily requests, so call it on explicit user action only.
 * `startEpochSeconds` bounds how far back transactions are fetched.
 */
export function fetchSimplefinPreview(startEpochSeconds: number): Promise<SimplefinPreview> {
  return apiRequest('GET', `simplefin/accounts?start-date=${Math.floor(startEpochSeconds)}`);
}

/** Imports the account set the server fetched for the last preview. */
export async function syncSimplefin(choices: Record<string, SimplefinLinkChoice>): Promise<SimplefinSyncResult> {
  const result = await apiRequest<SimplefinSyncResult>('POST', 'simplefin/sync', { choices });
  notifyDataChanged();
  return result;
}

/** How often to look while a sync's new transactions are being categorized, and for how long at most. */
const CATEGORIZING_POLL_MS = 1_000;
const CATEGORIZING_POLL_LIMIT = 180;

/**
 * Waits for the background categorizing a sync started (local status polls
 * only — never the bank), then refreshes every view so the new categories
 * show. Resolves with the final status.
 */
export async function waitForCategorizing(): Promise<SimplefinStatus> {
  let status = await getSimplefinStatus();
  for (let polls = 0; status.categorizing && polls < CATEGORIZING_POLL_LIMIT; polls += 1) {
    await new Promise((resolve) => setTimeout(resolve, CATEGORIZING_POLL_MS));
    status = await getSimplefinStatus();
  }
  notifyDataChanged();
  return status;
}
