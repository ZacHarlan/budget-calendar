import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { AlertService } from '../../server/alerts/alertService';
import { type BankSync, createBankSync } from '../../server/bankSync';
import { runScheduledSyncIfDue, startJobs } from '../../server/jobs';
import type { Repos } from '../../server/repos';
import { getTestBackend, resetTestBackend, simplefinUpstream, type TestBackend } from '../support/backend';
import { db } from '../support/testDb';

const noonUtc = (iso: string) => Date.parse(`${iso}T12:00:00Z`) / 1000;

const accountSet = (extraTx: object[] = []) => ({
  errlist: [],
  accounts: [
    {
      id: 'ACT-1', name: 'Checking', org: { name: 'My Bank' }, balance: '100.00', 'balance-date': noonUtc('2026-09-18'),
      transactions: [{ id: 'T1', posted: noonUtc('2026-09-10'), amount: '-1.00', description: 'ONE' }, ...extraTx],
    },
    { id: 'ACT-NEW', name: 'Surprise Loan', org: { name: 'My Bank' }, balance: '-5.00', 'balance-date': noonUtc('2026-09-18'), transactions: [] },
  ],
});

let backend: TestBackend;
beforeEach(async () => {
  await resetTestBackend();
  backend = await getTestBackend();
  simplefinUpstream.handler = async () => Response.json(accountSet());
});

const HOUR = 3_600_000;

describe('bank sync orchestration', () => {
  test('preview spends one request; sync reuses the fetched set and spends none', async () => {
    const preview = await backend.bankSync.fetchPreview(new URLSearchParams({ 'start-date': '1750000000' }));
    expect(preview.accounts.map((a) => [a.label, a.transactionCount, a.defaultChoice.kind])).toEqual([
      ['My Bank – Checking', 1, 'create'],
      ['My Bank – Surprise Loan', 0, 'create'],
    ]);
    const result = await backend.bankSync.syncFetched({ 'ACT-1': { kind: 'create' }, 'ACT-NEW': { kind: 'skip' } });
    expect(result.accounts).toMatchObject([{ accountName: 'My Bank – Checking', imported: 1 }]);
    expect(simplefinUpstream.calls).toHaveLength(1);
    expect(await backend.bankSync.status()).toMatchObject({
      configured: true,
      lastRun: { trigger: 'manual', status: 'ok', imported: 1 },
    });
  });

  test('sync without a (fresh) fetch is refused rather than silently re-fetching', async () => {
    await expect(backend.bankSync.syncFetched({})).rejects.toMatchObject({ code: 'fetch-first', status: 409 });

    let clock = 1_000_000;
    const timed = createBankSync({ ...backend, fetchImpl: simplefinUpstream.handler, now: () => clock });
    await timed.fetchPreview(new URLSearchParams());
    clock += 31 * 60_000;
    await expect(timed.syncFetched({})).rejects.toMatchObject({ code: 'fetch-first', message: expect.stringMatching(/click Check bank again/) });
  });

  test('a failed run is recorded with a credential-free message', async () => {
    simplefinUpstream.handler = async () => new Response('', { status: 403 });
    await expect(backend.bankSync.syncLinkedAccounts()).rejects.toMatchObject({ code: 'access-revoked' });
    const { lastRun } = await backend.bankSync.status();
    expect(lastRun).toMatchObject({ trigger: 'scheduled', status: 'error' });
    expect(lastRun?.message).not.toContain('secret');
  });
});

describe('scheduled sync job', () => {
  const deps = (now: number, autoSyncHours = 12) => ({ ...backend, autoSyncHours, now: () => now });

  test('does nothing until an account is linked, and never when disabled', async () => {
    expect(await runScheduledSyncIfDue(deps(Date.now()))).toEqual({ ran: false, reason: 'no-linked-accounts' });
    expect(await runScheduledSyncIfDue(deps(Date.now(), 0))).toEqual({ ran: false, reason: 'disabled' });
    expect(simplefinUpstream.calls).toHaveLength(0);
  });

  test('syncs linked accounts only when due; never creates or remembers-as-skipped unknown accounts', async () => {
    await backend.bankSync.fetchPreview(new URLSearchParams());
    await backend.bankSync.syncFetched({ 'ACT-1': { kind: 'create' } });
    const start = Date.now();

    expect(await runScheduledSyncIfDue(deps(start + 1 * HOUR))).toEqual({ ran: false, reason: 'not-due' });

    simplefinUpstream.handler = async () =>
      Response.json(accountSet([{ id: 'T2', posted: noonUtc('2026-09-19'), amount: '-2.00', description: 'TWO' }]));
    expect(await runScheduledSyncIfDue(deps(start + 13 * HOUR))).toEqual({ ran: true, imported: 1 });

    expect((await db.accounts.toArray()).map((a) => a.name)).toEqual(['My Bank – Checking']);
    expect((await backend.repos.getSettings()).simplefinIgnoredIds ?? []).not.toContain('ACT-NEW');
    expect(simplefinUpstream.calls.at(-1)).toMatch(/start-date=\d+/);
  });

  test('the interval is a setting (Settings › Bank), read on every check', async () => {
    await backend.bankSync.fetchPreview(new URLSearchParams());
    await backend.bankSync.syncFetched({ 'ACT-1': { kind: 'create' } });
    const later = Date.now() + 13 * HOUR;
    const fromSettings = { ...backend, now: () => later, autoSyncHours: async () => (await backend.repos.getSettings()).autoSyncHours ?? 12 };
    await backend.repos.saveSettings({ ...(await backend.repos.getSettings()), autoSyncHours: 24 });
    expect(await runScheduledSyncIfDue(fromSettings)).toEqual({ ran: false, reason: 'not-due' });
    await backend.repos.saveSettings({ ...(await backend.repos.getSettings()), autoSyncHours: 0 });
    expect(await runScheduledSyncIfDue(fromSettings)).toEqual({ ran: false, reason: 'disabled' });
    await backend.repos.saveSettings({ ...(await backend.repos.getSettings()), autoSyncHours: 12 });
    expect(await runScheduledSyncIfDue(fromSettings)).toMatchObject({ ran: true });
  });

  test('a failing sync is contained, recorded, and not retried until the next interval', async () => {
    await backend.bankSync.fetchPreview(new URLSearchParams());
    await backend.bankSync.syncFetched({ 'ACT-1': { kind: 'create' } });
    simplefinUpstream.handler = async () => new Response('', { status: 500 });

    const at = Date.now() + 13 * HOUR;
    expect(await runScheduledSyncIfDue(deps(at))).toMatchObject({ ran: true, error: expect.any(String) });
    // lastRunAt comes from the DB clock (≈ real now), so an immediate re-check is not due.
    expect(await runScheduledSyncIfDue(deps(Date.now() + 60_000))).toEqual({ ran: false, reason: 'not-due' });
  });
});

describe('startJobs', () => {
  test('a slow tick is never overlapped by the next one', async () => {
    vi.useFakeTimers();
    try {
      let syncs = 0;
      let finish: () => void = () => undefined;
      const bankSync = {
        isConnected: () => true,
        lastRunAt: async () => null,
        syncLinkedAccounts: () => {
          syncs += 1;
          return new Promise<{ imported: number }>((resolve) => (finish = () => resolve({ imported: 0 })));
        },
      } as unknown as BankSync;
      const repos = { listAccounts: async () => [{ id: 1, simplefinId: 'acct' }] } as unknown as Repos;
      const alerts = { runIfDue: vi.fn(async () => ({ ran: false, reason: 'disabled' })) } as unknown as AlertService;

      const stop = startJobs({ bankSync, repos, autoSyncHours: 12, alerts });
      await vi.advanceTimersByTimeAsync(10_000); // first tick starts a sync that hangs
      await vi.advanceTimersByTimeAsync(45 * 60_000); // three more ticks come and go
      expect(syncs).toBe(1);
      expect(alerts.runIfDue).not.toHaveBeenCalled();

      finish();
      await vi.advanceTimersByTimeAsync(0);
      expect(alerts.runIfDue).toHaveBeenCalledTimes(1);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
