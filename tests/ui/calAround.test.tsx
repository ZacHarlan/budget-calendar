import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { AiClient } from '../../server/ai/client';
import { App } from '../../src/App';
import { ChatPage } from '../../src/components/chat/ChatPage';
import { BankSyncModal } from '../../src/components/sync/BankSyncModal';
import { getSettings, saveSettings } from '../../src/db/settingsRepo';
import { addDaysISO, todayISO } from '../../src/services/dateUtils';
import { fakeAi, getTestBackend, simplefinUpstream } from '../support/backend';
import { db } from '../support/testDb';

const today = todayISO();
let modelCalls = 0;

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await saveSettings({ lowBalanceThresholdCents: 10_000, setupDone: true });
  const backend = await getTestBackend();
  const checking = await backend.repos.createAccount({ name: 'Checking', startingBalanceCents: 500_000, startingBalanceDate: addDaysISO(today, -30), createdAt: '' });
  // Pay every two weeks, the next in 3 days; a bank sync has brought transactions in.
  await backend.repos.createRule({ accountId: checking, description: 'Acme Corp Payroll', amountCents: 210_000, frequency: { kind: 'weekly', intervalWeeks: 2 }, startDate: addDaysISO(today, 3), createdAt: '' });
  await backend.db.query(`INSERT INTO simplefin_sync_runs (trigger, status, imported) VALUES ('manual', 'ok', 12)`);
  modelCalls = 0;
  const counting: AiClient = { model: 'm', callTool: async () => (modelCalls++, Promise.reject(new Error('no'))), converse: async () => (modelCalls++, Promise.reject(new Error('no'))) };
  fakeAi.client = counting;
});

const around = async (on: boolean) => saveSettings({ ...(await getSettings()), cal: { name: 'Cal', style: 'warm', motion: 'system', around: on } });

describe('Cal around the app', () => {
  test('the calendar opens with Cal’s line for the day; a celebration shows once, and never again after a reload — no model is asked', async () => {
    const first = render(<App />);
    const note = await screen.findByRole('region', { name: 'Cal’s note' });
    expect(note).toHaveTextContent('Cal: Payday in 3 days.');
    expect(within(note).getByRole('status')).toHaveTextContent('🎉 Your bank is connected — new transactions now come in by themselves.');
    first.unmount();

    render(<App />);
    const again = await screen.findByRole('region', { name: 'Cal’s note' });
    expect(again).toHaveTextContent('Cal: Payday in 3 days.');
    // Give the celebration a moment to (not) come back.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(within(again).queryByRole('status')).toBeNull();
    expect(modelCalls).toBe(0);
  }, 30_000);

  test('waiting and errors in Sync bank are said by Cal', async () => {
    simplefinUpstream.handler = async () => new Response('', { status: 403 });
    const user = userEvent.setup();
    render(<BankSyncModal accounts={[]} onClose={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: 'Fetch from bank' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/SimpleFIN denied access/);
    expect(alert).toHaveAttribute('data-cal-pose', 'concerned');
  });

  test('“Show Cal around the app” off: no line on the calendar, plain messages — but Cal still answers in the chat', async () => {
    await around(false);
    simplefinUpstream.handler = async () => new Response('', { status: 403 });
    const user = userEvent.setup();
    const app = render(<App />);
    expect(await screen.findByRole('button', { name: 'Today' })).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(screen.queryByRole('region', { name: 'Cal’s note' })).toBeNull();
    app.unmount();

    const modal = render(<BankSyncModal accounts={[]} onClose={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: 'Fetch from bank' }));
    const alert = await screen.findByRole('alert');
    expect(alert).not.toHaveAttribute('data-cal-pose');
    expect(document.querySelector('[data-cal-pose]')).toBeNull();
    modal.unmount();

    render(<ChatPage />);
    expect(await screen.findByRole('img', { name: 'Cal' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/Hi, I’m Cal\./)).toBeInTheDocument());
    expect(modelCalls).toBe(0);
  }, 30_000);
});
