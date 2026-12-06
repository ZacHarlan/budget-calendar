import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';
import { SettingsModal } from '../../src/components/settings/SettingsModal';
import { listAccounts } from '../../src/db/accountRepo';
import { getTestBackend, resetTestBackend } from '../support/backend';

describe('Settings › Your data', () => {
  test('Back up now downloads one file; Restore asks first, then puts it all back', async () => {
    await resetTestBackend();
    const backend = await getTestBackend();
    await backend.repos.createAccount({ name: 'Acme Checking', startingBalanceCents: 0, startingBalanceDate: '2026-10-01', createdAt: '' });
    const { bytes } = await backend.backups.download();
    await backend.db.query('DELETE FROM accounts');

    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="data" />);
    const link = await screen.findByRole('link', { name: 'Back up now' });
    expect(link).toHaveAttribute('href', '/api/backup');
    expect(link).toHaveAttribute('download');
    expect(screen.getByText(/Keys and passwords are never in it/)).toBeInTheDocument();

    await user.upload(screen.getByLabelText('Backup file'), new File([bytes], 'budget-calendar-backup-2026-10-17.tar.gz', { type: 'application/gzip' }));
    const ask = screen.getByRole('alertdialog', { name: 'Restore this backup?' });
    expect(ask).toHaveTextContent('budget-calendar-backup-2026-10-17.tar.gz');
    // Nothing happens until it is confirmed.
    expect(await listAccounts()).toEqual([]);
    await user.click(within(ask).getByRole('button', { name: 'Restore' }));
    // A restore opens the file as a database, saves what's there, then swaps: seconds when the whole suite runs at once.
    expect(await screen.findByRole('status', {}, { timeout: 30_000 })).toHaveTextContent('Restored. Reloading…');
    expect((await listAccounts()).map((account) => account.name)).toEqual(['Acme Checking']);
  }, 60_000);

  test('a file that isn’t a backup says so; Cancel changes nothing', async () => {
    await resetTestBackend();
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="data" />);
    await user.upload(await screen.findByLabelText('Backup file'), new File(['not a backup'], 'notes.gz'));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Restore' }));
    expect(await screen.findByText(/isn’t a Budget Calendar backup/, {}, { timeout: 30_000 })).toBeInTheDocument();

    await user.upload(screen.getByLabelText('Backup file'), new File(['x'], 'other.gz'));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  }, 60_000);
});
