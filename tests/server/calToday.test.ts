import { beforeEach, describe, expect, test } from 'vitest';
import { createCalToday } from '../../server/cal/calToday';
import { addDaysISO, todayISO } from '../../src/services/dateUtils';
import { fakeAi, getTestBackend, resetTestBackend, type TestBackend } from '../support/backend';

let backend: TestBackend;
const D = todayISO();
let day = D;

beforeEach(async () => {
  await resetTestBackend();
  backend = await getTestBackend();
  day = D;
  const checking = await backend.repos.createAccount({ name: 'Checking', startingBalanceCents: 500_000, startingBalanceDate: addDaysISO(D, -30), createdAt: '' });
  // Pay every two weeks, the next in 3 days (relative dates: no month edge matters).
  await backend.repos.createRule({ accountId: checking, description: 'Acme Corp Payroll', amountCents: 210_000, frequency: { kind: 'weekly', intervalWeeks: 2 }, startDate: addDaysISO(D, 3), createdAt: '' });
});

const service = () => createCalToday({ db: backend.db, repos: backend.repos, today: () => day });

describe('Cal around the app, on the server', () => {
  test('the greeting is chosen once a day and kept — new data the same day doesn’t change it; the next day does', async () => {
    expect(await service().get()).toMatchObject({ around: true, greeting: 'Payday in 3 days.' });
    // A bill due tomorrow appears mid-day: today's line stays.
    const [account] = await backend.repos.listAccounts();
    await backend.repos.createRule({ accountId: account!.id!, description: 'Phone Co', amountCents: -4_500, frequency: { kind: 'weekly', intervalWeeks: 2 }, startDate: addDaysISO(D, 1), createdAt: '' });
    expect((await service().get()).greeting).toBe('Payday in 3 days.');
    // The next day: the phone bill's first date is today (no longer ahead), and payday is in two days.
    day = addDaysISO(D, 1);
    expect((await service().get()).greeting).toBe('Payday in 2 days.');
  });

  test('a celebration is offered until it has been shown, then never again', async () => {
    await backend.db.query(`INSERT INTO simplefin_sync_runs (trigger, status, imported) VALUES ('manual', 'ok', 12)`);
    const first = await service().get();
    expect(first.celebration).toEqual({ key: 'first-sync', text: 'Your bank is connected — new transactions now come in by themselves.' });
    const call = (path: string, body?: unknown) =>
      backend.app.fetch(new Request(`http://localhost${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
    expect((await call('/api/cal/celebrations/seen', { key: 'first-sync' })).status).toBe(200);
    expect((await service().get()).celebration).toBeUndefined();
    expect(((await (await call('/api/cal/today')).json()) as { celebration?: unknown }).celebration).toBeUndefined();
    // A whole-object settings save (Settings' Save) can't bring it back: it's kept in its own row.
    await backend.repos.saveSettings({ ...(await backend.repos.getSettings()), lowBalanceThresholdCents: 5_000 });
    expect((await service().get()).celebration).toBeUndefined();
    expect((await call('/api/cal/celebrations/seen', {})).status).toBe(400);
  });

  test('with Cal kept to the chat, there is nothing to show — and no model is ever asked', async () => {
    let asked = 0;
    fakeAi.client = { model: 'm', callTool: async () => (asked++, Promise.reject(new Error('no'))), converse: async () => (asked++, Promise.reject(new Error('no'))) };
    await service().get();
    await backend.repos.saveSettings({ ...(await backend.repos.getSettings()), cal: { name: 'Cal', style: 'warm', motion: 'system', around: false } });
    expect(await service().get()).toEqual({ around: false });
    expect(asked).toBe(0);
  });

  test('the Monday email can be signed with Cal’s line for the day (off by default)', async () => {
    expect((await backend.alerts.preview()).weekly?.signOff).toBeUndefined();
    await backend.repos.saveSettings({ ...(await backend.repos.getSettings()), cal: { name: 'Penny', style: 'warm', motion: 'system', signOff: true } });
    expect((await backend.alerts.preview()).weekly?.signOff).toEqual({ name: 'Penny', text: expect.stringMatching(/\.$/) });
  });

  test('REGRESSION: two celebrations marked seen at the same moment are both remembered', async () => {
    await Promise.all([service().seen('a'), service().seen('b'), service().seen('c')]);
    const { rows } = await backend.db.query<{ value: string[] }>(`SELECT value FROM settings WHERE key = 'cal-celebrated'`);
    expect([...rows[0]!.value].sort()).toEqual(['a', 'b', 'c']);
  });

  test('REGRESSION: the Monday sign-off judges only the accounts the email watches', async () => {
    const [checking] = await backend.repos.listAccounts();
    // Unwatched savings about to overdraw: not the email's business.
    const savings = await backend.repos.createAccount({ name: 'Joint Savings', startingBalanceCents: 1_000, startingBalanceDate: addDaysISO(D, -30), createdAt: '' });
    await backend.repos.createRule({ accountId: savings, description: 'Transfer out', amountCents: -500_000, frequency: { kind: 'weekly', intervalWeeks: 2 }, startDate: addDaysISO(D, 2), createdAt: '' });
    await backend.repos.saveSettings({
      ...(await backend.repos.getSettings()),
      cal: { name: 'Cal', style: 'warm', motion: 'system', signOff: true },
      alerts: { enabled: true, lowBalance: true, billsDue: true, overdue: true, weekly: true, sendHour: 7, accountIds: [checking!.id!] },
    });
    const signOff = (await backend.alerts.preview()).weekly?.signOff;
    expect(signOff?.text).toBe('Payday in 3 days.');
  });
});
