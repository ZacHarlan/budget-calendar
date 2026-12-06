import type { SimplefinSyncRun } from '../../types';

/** The last bank sync in words people use ("Last automatic sync: … — 3 new transactions"), never its raw codes. */
export function lastSyncText(run: SimplefinSyncRun): string {
  const when = new Date(run.startedAt).toLocaleString();
  const outcome =
    run.status === 'ok'
      ? `${run.imported} new transaction${run.imported === 1 ? '' : 's'}`
      : run.status === 'running'
        ? 'still running'
        : 'didn’t finish';
  return `Last ${run.trigger === 'scheduled' ? 'automatic sync' : 'sync'}: ${when} — ${outcome}`;
}
