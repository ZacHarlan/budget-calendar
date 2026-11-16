import { writeFileSync } from 'node:fs';
import { beforeEach, describe, expect, test } from 'vitest';
import { syncLinkedNow } from '../../server/jobs';
import { getTestBackend, resetTestBackend, simplefinUpstream, TEST_ACCESS_URL, type TestBackend } from '../support/backend';

const noonUtc = (iso: string) => Date.parse(`${iso}T12:00:00Z`) / 1000;
const accountSet = (transactions: object[]) => ({
  errlist: [],
  accounts: [{ id: 'ACT-1', name: 'Checking', org: { name: 'My Bank' }, balance: '100.00', 'balance-date': noonUtc('2026-09-18'), transactions }],
});

let backend: TestBackend;
beforeEach(async () => {
  await resetTestBackend();
  backend = await getTestBackend();
  writeFileSync(backend.envPath, `SIMPLEFIN_ACCESS_URL=${TEST_ACCESS_URL}\n`);
  simplefinUpstream.handler = async () => Response.json(accountSet([{ id: 'T1', posted: noonUtc('2026-09-10'), amount: '-1.00', description: 'ONE' }]));
});

describe('the desktop app’s Sync now', () => {
  test('not connected, or nothing linked yet: says what to do — and asks SimpleFIN nothing', async () => {
    writeFileSync(backend.envPath, '');
    expect(await syncLinkedNow(backend)).toEqual({ ok: false, message: 'Your bank isn’t connected yet. Connect it in Settings › Bank.' });
    writeFileSync(backend.envPath, `SIMPLEFIN_ACCESS_URL=${TEST_ACCESS_URL}\n`);
    expect(await syncLinkedNow(backend)).toEqual({ ok: false, message: 'No bank accounts are linked yet. Use Sync bank in the app to choose them.' });
    expect(simplefinUpstream.calls).toHaveLength(0);
  });

  test('linked accounts sync at once (recorded as a manual run), and what came in is counted', async () => {
    await backend.bankSync.fetchPreview(new URLSearchParams());
    await backend.bankSync.syncFetched({ 'ACT-1': { kind: 'create' } });
    simplefinUpstream.handler = async () =>
      Response.json(accountSet([{ id: 'T1', posted: noonUtc('2026-09-10'), amount: '-1.00', description: 'ONE' }, { id: 'T2', posted: noonUtc('2026-09-12'), amount: '-2.00', description: 'TWO' }]));
    expect(await syncLinkedNow(backend)).toEqual({ ok: true, imported: 1 });
    expect((await backend.bankSync.status()).lastRun).toMatchObject({ trigger: 'manual', status: 'ok', imported: 1 });
  });

  test('SimpleFIN refusing is said in its plain words', async () => {
    await backend.bankSync.fetchPreview(new URLSearchParams());
    await backend.bankSync.syncFetched({ 'ACT-1': { kind: 'create' } });
    simplefinUpstream.handler = async () => new Response('', { status: 403 });
    const outcome = await syncLinkedNow(backend);
    expect(outcome).toEqual({ ok: false, message: expect.stringMatching(/^SimpleFIN denied access/) });
  });

  test('REGRESSION: shutting down waits for a Sync now that is still running (its categorizing is paid for)', async () => {
    await backend.bankSync.fetchPreview(new URLSearchParams());
    await backend.bankSync.syncFetched({ 'ACT-1': { kind: 'create' } });
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    simplefinUpstream.handler = async () => {
      await answered;
      return Response.json(accountSet([{ id: 'T1', posted: noonUtc('2026-09-10'), amount: '-1.00', description: 'ONE' }]));
    };
    const syncing = syncLinkedNow(backend);
    let idle = false;
    const waiting = backend.bankSync.whenIdle().then(() => (idle = true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(idle).toBe(false);
    answer();
    await syncing;
    await waiting;
    expect(idle).toBe(true);
  });
});
