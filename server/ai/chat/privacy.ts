import type { Account, EnrichedTransaction } from '../../../src/types';
import { descriptionKey } from '../descriptionKey';

/**
 * What the chat may show the model. Answering "what did I spend at Costco in
 * August" needs real rows, so the chat goes further than reports (which send
 * only description shapes and totals) — but not further than it must:
 *
 *  - accounts are named without their numbers ("… Mastercard®-1234 (1234)"
 *    becomes "… Mastercard®"), and never by database id;
 *  - bank text goes through `descriptionKey` (every digit masked, the account
 *    holder's name removed) — exactly what categorizing already sends;
 *  - a merchant name the model itself produced earlier is passed back as is;
 *  - anything else from the bank (a detected payee's name) has long digit runs
 *    masked, so no card, account or reference number survives.
 *
 * The PRIVACY test in tests/server/chat.test.ts checks every request.
 */

/** "…Mastercard®-1234 (1234)" → "…Mastercard®"; years stay ("2019 HONDA PILOT"). */
function stripNumbers(name: string): string {
  return name
    .replace(/\s*\([^)]*\d[^)]*\)\s*$/, '')
    .replace(/[\s\-–]*\d{3,}\s*$/, '')
    .replace(/\d{3,}/g, (run) => (/^(19|20)\d\d$/.test(run) ? run : '#'.repeat(run.length)))
    .trim();
}

/**
 * Names the model can use for each account — unique, number-free — and the
 * way back from a name it uses to the account.
 */
export function accountLabels(accounts: Account[]): { labelOf: (accountId: number) => string; entries: { account: Account; label: string }[] } {
  const used = new Map<string, number>();
  const entries = accounts
    .filter((account) => account.id !== undefined)
    .map((account) => {
      const base = stripNumbers(account.name) || 'Account';
      const seen = (used.get(base.toLowerCase()) ?? 0) + 1;
      used.set(base.toLowerCase(), seen);
      return { account, label: seen === 1 ? base : `${base} (${seen})` };
    });
  const byId = new Map(entries.map((entry) => [entry.account.id!, entry.label]));
  return { entries, labelOf: (accountId) => byId.get(accountId) ?? 'Unknown account' };
}

/** A transaction's name for the model: the model's own merchant name, else the masked bank text. */
export function merchantLabel(tx: Pick<EnrichedTransaction, 'merchant' | 'description'>): string {
  return tx.merchant?.trim() || descriptionKey(tx.description);
}

/** Bank-derived text other than a transaction description: long digit runs masked. */
export function maskNumbers(text: string): string {
  return text.replace(/\d{4,}/g, (run) => '#'.repeat(run.length)).replace(/\bNAME:\s.*$/i, '').trim();
}
