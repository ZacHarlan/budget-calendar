import type { BackupStatus } from '../types';
import { apiRequest, datasetQuery } from './http';

/**
 * Settings › Your data: backups of the built-in database. The server makes
 * and restores them; the browser downloads one (a plain link) or sends one
 * back to restore.
 */

export function getBackupStatus(): Promise<BackupStatus> {
  return apiRequest('GET', 'backup/status');
}

/** Where "Back up now" downloads from (the browser loads it itself, like a receipt picture). */
export const backupDownloadUrl = (): string => `/api/backup${datasetQuery()}`;

/** Replaces everything with the backup in `file` (the current data is saved as a backup first). */
export function restoreBackup(file: Blob): Promise<{ applied: string[] }> {
  return apiRequest('POST', 'backup/restore', file);
}
