import { readFileSync, writeFileSync } from 'node:fs';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { SettingsModal } from '../../src/components/settings/SettingsModal';
import { getSettings } from '../../src/db/settingsRepo';
import { getTestBackend, simplefinUpstream } from '../support/backend';
import { db } from '../support/testDb';

const CLAIM_URL = 'https://bridge.test/simplefin/claim/ui-token-456';
const TOKEN = Buffer.from(CLAIM_URL).toString('base64');

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  writeFileSync((await getTestBackend()).envPath, '');
});

describe('Settings › Bank', () => {
  test('connect with a setup token (Enter works, Settings stays open), then disconnect', async () => {
    simplefinUpstream.handler = async (url) => (url === CLAIM_URL ? new Response('https://u:p@bridge.test/simplefin') : new Response('', { status: 404 }));
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<SettingsModal onClose={onClose} section="bank" />);
    expect(await screen.findByText(/not connected\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'SimpleFIN Bridge' })).toHaveAttribute('href', 'https://beta-bridge.simplefin.org/');

    await user.type(screen.getByLabelText('Setup token'), `${TOKEN}{Enter}`);
    expect(await screen.findByRole('status')).toHaveTextContent('Connected. Click Sync bank to choose which accounts to bring in.');
    expect(screen.getByText(/connected through SimpleFIN\./)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(readFileSync((await getTestBackend()).envPath, 'utf8')).toMatch(/^SIMPLEFIN_ACCESS_URL=https:\/\/u:p@bridge\.test\/simplefin$/m);

    await user.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByText(/not connected\./)).toBeInTheDocument();
  });

  test('a refused token says why and keeps nothing', async () => {
    simplefinUpstream.handler = async () => new Response('', { status: 403 });
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="bank" />);
    await user.type(await screen.findByLabelText('Setup token'), TOKEN);
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/works once/);
    expect(readFileSync((await getTestBackend()).envPath, 'utf8')).not.toMatch(/SIMPLEFIN_ACCESS_URL=.+/);
  });

  test('how often linked accounts sync is saved with Settings', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<SettingsModal onClose={onClose} section="bank" />);
    await user.selectOptions(await screen.findByLabelText('Sync linked accounts automatically'), 'Once a day');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect((await getSettings()).autoSyncHours).toBe(24);
  });
});
