import { useMemo } from 'react';
import type {
  ISODate,
  SimplefinLinkChoice,
  SimplefinPreview,
  SimplefinStatus,
  SimplefinSyncResult,
} from '../types';
import { fetchSimplefinPreview, getSimplefinStatus, syncSimplefin, waitForCategorizing } from '../services/dataService';
import { isoDateToEpochSeconds } from '../services/dateUtils';

/**
 * The SimpleFIN bank-sync pipeline surfaced to the sync modal. The server
 * does the work (it holds the credentials and the fetched bank data); the
 * modal drives these steps.
 */
interface SimplefinSync {
  status: () => Promise<SimplefinStatus>;
  /** One request against SimpleFIN's ~24/day budget — call on user action only. */
  fetchPreview: (startDate: ISODate) => Promise<SimplefinPreview>;
  sync: (choices: Record<string, SimplefinLinkChoice>) => Promise<SimplefinSyncResult>;
  /** After a sync that is categorizing in the background: resolves when it is done (and the views have refreshed). */
  waitForCategorizing: () => Promise<SimplefinStatus>;
}

export function useSimplefinSync(): SimplefinSync {
  return useMemo(
    () => ({
      status: getSimplefinStatus,
      fetchPreview: (startDate) => fetchSimplefinPreview(isoDateToEpochSeconds(startDate)),
      sync: syncSimplefin,
      waitForCategorizing,
    }),
    [],
  );
}
