import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test } from 'vitest';
import { App } from '../../src/App';
import { AiError, type AiClient } from '../../server/ai/client';
import { saveSettings } from '../../src/db/settingsRepo';
import { fakeAi, getTestBackend, simplefinUpstream } from '../support/backend';
import { db } from '../support/testDb';

/**
 * The notice under the header: what has stopped working, each with a button
 * to the Settings section that fixes it and Hide (for this visit only).
 * Invented data only.
 */

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await saveSettings({ lowBalanceThresholdCents: 10_000, setupDone: true });
});

const notice = () => screen.findByRole('status', { name: 'Needs attention' });
const selectedTab = () => within(screen.getByRole('tablist', { name: 'Settings sections' })).getByRole('tab', { selected: true });

/** The bank said a connection needs attention on the last sync (as the scheduled sync records it). */
async function bankSaysAttention() {
  const backend = await getTestBackend();
  await backend.repos.createAccount({ name: 'Northwind Card', startingBalanceCents: 0, startingBalanceDate: '2026-09-01', simplefinId: 'ACT-1', createdAt: '' });
  simplefinUpstream.handler = async () =>
    Response.json({ errlist: [{ code: 'con.auth', msg: 'Connection to Northwind Card may need attention' }], accounts: [] });
  await backend.bankSync.syncLinkedAccounts('scheduled');
}

describe('the attention notice', () => {
  test('nothing wrong: no notice', async () => {
    render(<App />);
    expect(await screen.findByLabelText('Month agenda')).toBeInTheDocument();
    // Give the app's question time to come back.
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(screen.queryByRole('status', { name: 'Needs attention' })).not.toBeInTheDocument();
  });

  test('the bank’s warning shows; its button opens Settings at Bank', async () => {
    await bankSaysAttention();
    const user = userEvent.setup();
    render(<App />);
    const shown = await notice();
    expect(shown).toHaveTextContent('Your bank connection says: “Connection to Northwind Card may need attention.”');
    await user.click(within(shown).getByRole('button', { name: 'Open bank settings' }));
    expect(await screen.findByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
    expect(selectedTab()).toHaveTextContent('Bank');
  });

  test('a refused AI key: the button opens Settings at AI; Hide puts it away for this visit', async () => {
    const backend = await getTestBackend();
    const refusing: AiClient = {
      model: 'anthropic.claude-opus-5',
      callTool: async () => {
        throw new AiError('auth', 'Amazon Bedrock rejected the request.');
      },
    };
    fakeAi.client = refusing;
    await expect((await backend.ai.job()).client!.callTool({} as never)).rejects.toBeInstanceOf(AiError);

    const user = userEvent.setup();
    const first = render(<App />);
    const shown = await notice();
    expect(shown).toHaveTextContent('Amazon Bedrock turned down the app’s key');
    await user.click(within(shown).getByRole('button', { name: 'Open AI settings' }));
    expect(selectedTab()).toHaveTextContent('AI');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    await user.click(within(await notice()).getByRole('button', { name: 'Hide' }));
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Needs attention' })).not.toBeInTheDocument());
    // Coming back to the window asks again (the bank's new warning shows), and the hidden one stays hidden for this visit…
    await bankSaysAttention();
    await act(async () => {
      fireEvent.focus(window);
    });
    expect(await notice()).toHaveTextContent('Your bank connection says');
    expect(await notice()).not.toHaveTextContent('Amazon Bedrock');

    // …but it is not stored anywhere: the next visit shows it again, as long as it lasts.
    first.unmount();
    render(<App />);
    expect(await notice()).toHaveTextContent('Amazon Bedrock turned down the app’s key');
  });

  test('a problem put right goes away when the window comes back into focus', async () => {
    await bankSaysAttention();
    render(<App />);
    await notice();
    simplefinUpstream.handler = async () => Response.json({ errlist: [], accounts: [] });
    await (await getTestBackend()).bankSync.syncLinkedAccounts('scheduled');
    await act(async () => {
      fireEvent.focus(window);
    });
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Needs attention' })).not.toBeInTheDocument());
  });
});
