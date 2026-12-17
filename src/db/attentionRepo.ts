import type { AttentionProblem } from '../types';
import { apiRequest } from './http';

/**
 * What has stopped working (the daily email, the AI key, the bank, backups),
 * for the notice under the header. The server only reads what it already
 * knows, so this is cheap to ask on page load and window focus.
 */
export async function getAttention(): Promise<AttentionProblem[]> {
  return (await apiRequest<{ problems: AttentionProblem[] }>('GET', 'attention')).problems;
}
