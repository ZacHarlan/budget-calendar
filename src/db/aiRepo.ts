import type { AiAggregates, AiCorrectionResult, AiModelList, AiPromptsConfig, AiPromptTexts, AiProviderName, AiReport, AiStatus, ISODate } from '../types';
import { apiRequest } from './http';
import { notifyDataChanged, notifySettingsChanged } from './changeBus';

/**
 * AI endpoints. Every model call happens on the server (which holds the
 * service's key); the browser only starts runs, reads results and settings.
 */

export function getAiStatus(): Promise<AiStatus> {
  return apiRequest('GET', 'ai/status');
}

/** The AI connection as Settings shows it — never the key itself. */
export type AiConnectionStatus = Pick<AiStatus, 'provider' | 'serviceName' | 'configured' | 'savedKeys' | 'model' | 'modelName' | 'region'>;

/**
 * Uses `provider` from now on, with a new key when given (the server checks it,
 * stores it, and never sends it back). `saved`: whether anything was written —
 * a key the service refuses is not; `problem` says why, or what is left to know.
 */
/** `use: false` saves the key only and keeps the service in use (Shop Local's web search key). */
export async function saveAiConnection(input: { provider: AiProviderName; apiKey?: string; region?: string; use?: boolean }): Promise<{ status: AiConnectionStatus; saved: boolean; problem?: string }> {
  const result = await apiRequest<{ status: AiConnectionStatus; saved: boolean; problem?: string }>('POST', 'ai/connection', input);
  // Pages that offer AI (Reports' Run analysis) re-read whether it is set up — no reload needed.
  if (result.saved) notifySettingsChanged();
  return result;
}

/** Forgets `provider`'s key. */
export async function removeAiConnection(provider: AiProviderName): Promise<{ status: AiConnectionStatus }> {
  const result = await apiRequest<{ status: AiConnectionStatus }>('POST', 'ai/connection/remove', { provider });
  notifySettingsChanged();
  return result;
}

/** The models the AI service offers (a free listing — no model is called). */
export function listAiModels(): Promise<AiModelList> {
  return apiRequest('GET', 'ai/models');
}

/** The editable prompts: built-in text, the rules the app always adds, and the user's saved versions (Settings › AI › Prompts). */
export function getAiPrompts(): Promise<AiPromptsConfig> {
  return apiRequest('GET', 'ai/prompts');
}

/** Saves the user's versions (only real edits are kept); returns what was stored. */
export function saveAiPrompts(prompts: AiPromptTexts): Promise<{ saved: AiPromptTexts }> {
  return apiRequest('POST', 'ai/prompts', { prompts });
}

/** The numbers for a period, computed live by the server. Free and instant — never calls the model. */
const forAccounts = (accountIds?: number[]) => (accountIds === undefined ? '' : `&accountIds=${accountIds.join(',')}`);

export function getAiSummary(periodStart: ISODate, periodEnd: ISODate, accountIds?: number[]): Promise<AiAggregates> {
  return apiRequest('GET', `ai/summary?periodStart=${periodStart}&periodEnd=${periodEnd}${forAccounts(accountIds)}`);
}

/** `latest` is the newest run of any period; `latestCompleted` is the newest finished write-up FOR the given period. */
export function getLatestAiReports(
  periodStart: ISODate,
  periodEnd: ISODate,
  accountIds?: number[],
): Promise<{ latest: AiReport | null; latestCompleted: AiReport | null }> {
  return apiRequest('GET', `ai/reports/latest?periodStart=${periodStart}&periodEnd=${periodEnd}${forAccounts(accountIds)}`);
}

/** Starts a background run (calls the model — costs tokens); poll `getLatestAiReports` for progress. */
export function startAiReport(periodStart: ISODate, periodEnd: ISODate, accountIds?: number[]): Promise<AiReport> {
  return apiRequest('POST', 'ai/reports', { periodStart, periodEnd, accountIds });
}

/** Writes AI categories onto uncategorized transactions (never overwrites the user's). */
export async function applyAiCategories(): Promise<{ updated: number }> {
  const result = await apiRequest<{ updated: number }>('POST', 'ai/apply-categories');
  notifyDataChanged();
  return result;
}

/**
 * Corrects what the AI learned about this transaction's kind (its merchant
 * name and category). Applies to every matching transaction and sticks —
 * or, with `sameAmount`, only to those of exactly this one's amount.
 */
export async function correctAiCategory(transactionId: number, merchant: string, category: string, sameAmount = false): Promise<AiCorrectionResult> {
  const result = await apiRequest<AiCorrectionResult>('POST', 'ai/corrections', { transactionId, merchant, category, ...(sameAmount && { sameAmount }) });
  notifyDataChanged();
  return result;
}
