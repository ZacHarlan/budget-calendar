import type { LegacyDump, LegacyImportResult } from '../types';
import { rpc } from '../db/http';
import { notifyDataChanged } from '../db/changeBus';
import { readLegacyDump } from '../db/legacyIndexedDb';

/**
 * One-time move of the pre-Postgres browser data (IndexedDB) to the server.
 * The browser copy is never modified — a localStorage flag just stops the
 * offer from reappearing; the server independently refuses a second import.
 */

const DONE_FLAG = 'budget-calendar:legacy-migrated';

function isDone(): boolean {
  try {
    return localStorage.getItem(DONE_FLAG) !== null;
  } catch {
    return false;
  }
}

function markDone(): void {
  try {
    localStorage.setItem(DONE_FLAG, new Date().toISOString());
  } catch {
    // Storage unavailable: the server-side guard still prevents a double import.
  }
}

/** The legacy data awaiting migration, or null when there is nothing to offer. */
export async function findLegacyData(): Promise<LegacyDump | null> {
  if (isDone()) return null;
  try {
    return await readLegacyDump();
  } catch {
    return null; // IndexedDB blocked/unavailable — nothing to migrate from here.
  }
}

export async function migrateLegacyData(dump: LegacyDump): Promise<LegacyImportResult> {
  const result = await rpc('importLegacyData', dump);
  markDone();
  notifyDataChanged();
  return result;
}

export function dismissLegacyData(): void {
  markDone();
}
