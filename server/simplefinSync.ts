import type {
  Account,
  ISODate,
  SimplefinAccount,
  SimplefinAccountResult,
  SimplefinAccountSet,
  SimplefinLinkChoice,
  SimplefinPreview,
  SimplefinSyncResult,
} from '../src/types';
import { parseAmountToCents } from '../src/services/amountParse';
import { dayIndex, epochSecondsToISODate } from '../src/services/dateUtils';
import type { NewTransaction, Repos } from './repos';

/**
 * Bank sync: turns a SimpleFIN account set into accounts and transactions.
 * Runs server-side so the same code serves the sync modal and the scheduled
 * job (server/jobs.ts).
 *
 * - Each SimpleFIN account is created as / linked to a local account
 *   (`Account.simplefinId`), or skipped (remembered in settings).
 * - A synced account's starting balance is re-anchored to the bank's
 *   reported balance + balance date: the bank is the source of truth, and
 *   the balance formula back-computes earlier days from it.
 * - Dedup is two-pass: by SimpleFIN transaction id (`importHash =
 *   "simplefin:<id>"`, making re-syncs idempotent), then by the same amount
 *   within `SAME_TRANSACTION_DAYS` (one-to-one, closest date first) against
 *   rows that did NOT come from SimpleFIN, so linking an account that already
 *   holds manual (or previously imported) history does not double it up, and
 *   a payment typed in ahead of time is not counted again when the bank
 *   posts it a day or two off.
 * - Pending transactions are ignored until they post.
 * - The bank's extra fields (payee, memo, mcc, …) are kept in `bank_meta`.
 */

const HASH_PREFIX = 'simplefin:';

/** The bank can date a transaction a day or two from when it was typed in or exported. */
export const SAME_TRANSACTION_DAYS = 3;

/** Bank-supplied text is untrusted: strip control chars, collapse, cap length. */
export function sanitizeBankText(raw: unknown, maxLength = 200): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

/** "Institution – Account name", from v1 `org` or v2 `connections`. */
export function simplefinAccountLabel(set: SimplefinAccountSet, account: SimplefinAccount): string {
  const connection = set.connections?.find((c) => c.conn_id === account.conn_id);
  const institution = sanitizeBankText(account.org?.name ?? connection?.name ?? account.org?.domain);
  const name = sanitizeBankText(account.name) || 'Account';
  return institution ? `${institution} – ${name}` : name;
}

export function simplefinWarnings(set: SimplefinAccountSet): string[] {
  return [
    ...(set.errors ?? []).map((message) => sanitizeBankText(message)),
    ...(set.errlist ?? []).map((error) => sanitizeBankText(error?.msg)),
  ].filter((message) => message.length > 0);
}

interface NormalizedBankRow {
  simplefinTxId: string;
  date: ISODate;
  description: string;
  amountCents: number;
  bankMeta?: Record<string, unknown>;
}

const BANK_META_FIELDS = ['payee', 'memo', 'mcc', 'transacted_at'] as const;

function bankMetaOf(tx: object): Record<string, unknown> | undefined {
  const meta: Record<string, unknown> = {};
  for (const field of BANK_META_FIELDS) {
    const value = (tx as Record<string, unknown>)[field];
    if (typeof value === 'string' && value.trim()) meta[field] = sanitizeBankText(value, 500);
    else if (typeof value === 'number' && Number.isFinite(value)) meta[field] = value;
  }
  return Object.keys(meta).length > 0 ? meta : undefined;
}

export function normalizeSimplefinTransactions(account: SimplefinAccount): {
  rows: NormalizedBankRow[];
  skippedPending: number;
  problems: string[];
} {
  const rows: NormalizedBankRow[] = [];
  const problems: string[] = [];
  let skippedPending = 0;

  for (const tx of account.transactions ?? []) {
    if (tx.pending || !tx.posted) {
      skippedPending += 1;
      continue;
    }
    const amountCents = parseAmountToCents(String(tx.amount ?? ''));
    if (typeof tx.id !== 'string' || !tx.id || !Number.isFinite(tx.posted) || amountCents === null) {
      problems.push(`Skipped a malformed transaction on "${sanitizeBankText(account.name)}".`);
      continue;
    }
    rows.push({
      simplefinTxId: tx.id,
      date: epochSecondsToISODate(tx.posted),
      description: sanitizeBankText(tx.description) || '(no description)',
      amountCents,
      bankMeta: bankMetaOf(tx),
    });
  }
  return { rows, skippedPending, problems };
}

/** Default choice per SimpleFIN account: existing link → remembered skip → create. */
export async function defaultSimplefinChoices(
  repos: Repos,
  set: SimplefinAccountSet,
): Promise<Record<string, SimplefinLinkChoice>> {
  const [accounts, settings] = await Promise.all([repos.listAccounts(), repos.getSettings()]);
  const ignored = new Set(settings.simplefinIgnoredIds ?? []);
  const choices: Record<string, SimplefinLinkChoice> = {};
  for (const remote of set.accounts) {
    const linked = accounts.find((a) => a.simplefinId === remote.id);
    if (linked?.id !== undefined) choices[remote.id] = { kind: 'link', accountId: linked.id };
    else if (ignored.has(remote.id)) choices[remote.id] = { kind: 'skip' };
    else choices[remote.id] = { kind: 'create' };
  }
  return choices;
}

/** What the sync modal shows: labels + counts, never the transactions themselves. */
export async function previewSimplefin(repos: Repos, set: SimplefinAccountSet): Promise<SimplefinPreview> {
  const defaults = await defaultSimplefinChoices(repos, set);
  return {
    accounts: set.accounts.map((remote) => ({
      simplefinId: remote.id,
      label: simplefinAccountLabel(set, remote),
      transactionCount: remote.transactions?.length ?? 0,
      defaultChoice: defaults[remote.id] ?? { kind: 'skip' },
    })),
    warnings: simplefinWarnings(set),
  };
}

async function resolveLocalAccount(
  repos: Repos,
  set: SimplefinAccountSet,
  remote: SimplefinAccount,
  choice: Exclude<SimplefinLinkChoice, { kind: 'skip' }>,
  localAccounts: Account[],
): Promise<{ id: number; name: string }> {
  const balanceCents = parseAmountToCents(String(remote.balance ?? ''));
  const balanceDate = Number.isFinite(remote['balance-date']) && remote['balance-date'] > 0
    ? epochSecondsToISODate(remote['balance-date'])
    : null;
  const anchor =
    balanceCents !== null && balanceDate !== null
      ? { startingBalanceCents: balanceCents, startingBalanceDate: balanceDate }
      : null;

  if (choice.kind === 'link') {
    const local = localAccounts.find((a) => a.id === choice.accountId);
    if (!local) throw new Error('The account chosen for linking no longer exists.');
    await repos.updateAccount(choice.accountId, { simplefinId: remote.id, ...(anchor ?? {}) });
    return { id: choice.accountId, name: local.name };
  }

  const name = simplefinAccountLabel(set, remote);
  const id = await repos.createAccount({
    name,
    startingBalanceCents: anchor?.startingBalanceCents ?? 0,
    startingBalanceDate: anchor?.startingBalanceDate ?? epochSecondsToISODate(Math.floor(Date.now() / 1000)),
    simplefinId: remote.id,
    createdAt: new Date().toISOString(),
  });
  return { id, name };
}

export async function syncSimplefinAccounts(
  repos: Repos,
  set: SimplefinAccountSet,
  choices: Record<string, SimplefinLinkChoice>,
): Promise<SimplefinSyncResult & { importedDescriptions: string[] }> {
  const warnings = simplefinWarnings(set);
  const results: SimplefinAccountResult[] = [];
  /** What came in, for categorizing it first (server-side only; never sent to the browser). */
  const importedDescriptions: string[] = [];
  const localAccounts = await repos.listAccounts();
  const now = new Date().toISOString();

  for (const remote of set.accounts) {
    const choice = choices[remote.id] ?? { kind: 'skip' };
    if (choice.kind === 'skip') continue;

    // One SimpleFIN account per local account: moving a link releases the old one.
    for (const stale of localAccounts) {
      const isTarget = choice.kind === 'link' && stale.id === choice.accountId;
      if (stale.simplefinId === remote.id && stale.id !== undefined && !isTarget) {
        await repos.updateAccount(stale.id, { simplefinId: undefined });
      }
    }

    const local = await resolveLocalAccount(repos, set, remote, choice, localAccounts);
    const { rows, skippedPending, problems } = normalizeSimplefinTransactions(remote);
    warnings.push(...problems);

    const existing = await repos.listTransactionsForAccount(local.id);
    const knownHashes = new Set<string>();
    /** Rows that did not come from SimpleFIN and no bank row has stood for yet. */
    const unmatched = new Set(existing.filter((tx) => !tx.importHash?.startsWith(HASH_PREFIX)));
    for (const tx of existing) if (tx.importHash?.startsWith(HASH_PREFIX)) knownHashes.add(tx.importHash);

    const toInsert: NewTransaction[] = [];
    let skippedDuplicates = 0;
    for (const row of [...rows].sort((a, b) => a.date.localeCompare(b.date))) {
      const importHash = `${HASH_PREFIX}${row.simplefinTxId}`;
      if (knownHashes.has(importHash)) {
        skippedDuplicates += 1;
        continue;
      }
      knownHashes.add(importHash);
      const day = dayIndex(row.date);
      const twin = [...unmatched]
        .filter((tx) => tx.amountCents === row.amountCents && Math.abs(dayIndex(tx.date) - day) <= SAME_TRANSACTION_DAYS)
        .sort((a, b) => Math.abs(dayIndex(a.date) - day) - Math.abs(dayIndex(b.date) - day))[0];
      if (twin) {
        unmatched.delete(twin);
        skippedDuplicates += 1;
        continue;
      }
      toInsert.push({
        accountId: local.id,
        date: row.date,
        description: row.description,
        amountCents: row.amountCents,
        source: 'simplefin',
        importHash,
        bankMeta: row.bankMeta,
        createdAt: now,
      });
    }

    await repos.insertBankTransactions(toInsert);
    importedDescriptions.push(...toInsert.map((tx) => tx.description));
    // With the new balance and history in: a card linked while paid off is a debt once it is used;
    // checking overdrawn for a bad week is still checking (the whole recent history decides, not one day).
    await repos.reinferAccountKind(local.id);
    results.push({
      simplefinId: remote.id,
      accountName: local.name,
      imported: toInsert.length,
      skippedDuplicates,
      skippedPending,
    });
  }

  await rememberIgnored(repos, set, choices);
  return { accounts: results, warnings, importedDescriptions };
}

async function rememberIgnored(
  repos: Repos,
  set: SimplefinAccountSet,
  choices: Record<string, SimplefinLinkChoice>,
): Promise<void> {
  const settings = await repos.getSettings();
  const ignored = new Set(settings.simplefinIgnoredIds ?? []);
  for (const remote of set.accounts) {
    // Only an explicit decision is remembered; an account with no choice
    // (e.g. one the scheduled job has never been told about) stays undecided.
    const kind = choices[remote.id]?.kind;
    if (kind === 'skip') ignored.add(remote.id);
    else if (kind !== undefined) ignored.delete(remote.id);
  }
  const next = [...ignored].sort();
  if (JSON.stringify(next) === JSON.stringify([...(settings.simplefinIgnoredIds ?? [])].sort())) return;
  await repos.saveSettings({ ...settings, simplefinIgnoredIds: next });
}
