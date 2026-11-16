import type { AfterImport } from '../bankSync';
import type { Repos } from '../repos';
import type { ReportService } from './reportService';

/**
 * What runs after a sync brings in transactions: categorize the new shapes
 * (unless the user switched it off), described in one short line for the
 * sync log and the sync dialog. Shared by the server and the test backend
 * so tests exercise the real wiring.
 */
export function categorizeAfterImport(repos: Repos, reports: ReportService): AfterImport {
  const enabled = async () => (await repos.getSettings()).autoCategorize !== false && reports.canAutoCategorize();
  return {
    // Asked before the sync reports "categorizing": switched off, no Bedrock, or backing off — then it won't.
    willRun: enabled,
    run: async (fresh) => {
      if (!(await enabled())) return null;
      const outcome = await reports.autoCategorize(fresh);
      if (outcome.status === 'skipped') return null;
      if (outcome.status === 'error') {
        const kept = outcome.newlyCategorized > 0 ? `Categorized ${outcome.newlyCategorized} new kinds of transactions, then ` : '';
        return { note: `${kept}${kept ? 'c' : 'C'}ategorizing new transactions failed: ${outcome.message}`, categorized: outcome.newlyCategorized };
      }
      if (outcome.newlyCategorized === 0 && outcome.deferred === 0) return null;
      const later = outcome.deferred > 0 ? `, ${outcome.deferred} more next time` : '';
      return { note: `Categorized ${outcome.newlyCategorized} new kinds of transactions${later}.`, categorized: outcome.newlyCategorized };
    },
  };
}
