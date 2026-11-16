import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { SettingsModal } from '../../src/components/settings/SettingsModal';
import * as about from '../../src/db/aboutRepo';
import { saveSettings } from '../../src/db/settingsRepo';
import { db } from '../support/testDb';

// The test API isn't the desktop app; the desktop app's answers are stood in for where needed.
vi.mock('../../src/db/aboutRepo', async (original) => ({ ...(await original<typeof import('../../src/db/aboutRepo')>()), getDesktop: vi.fn(), setOpenAtLogin: vi.fn() }));

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await saveSettings({ lowBalanceThresholdCents: 10_000, setupDone: true });
  vi.mocked(about.getDesktop).mockReset();
  vi.mocked(about.setOpenAtLogin).mockReset();
});

const LABEL = /Open Budget Calendar when I log in/;

test('anywhere but the desktop app there is no open-at-login switch', async () => {
  vi.mocked(about.getDesktop).mockResolvedValue({ desktop: false });
  render(<SettingsModal onClose={vi.fn()} />);
  expect(await screen.findByRole('heading', { name: 'General' })).toBeInTheDocument();
  await waitFor(() => expect(about.getDesktop).toHaveBeenCalled());
  expect(screen.queryByRole('checkbox', { name: LABEL })).toBeNull();
});

test('in the desktop app: on by default, and unticking it is saved at once (no Save needed)', async () => {
  vi.mocked(about.getDesktop).mockResolvedValue({ desktop: true, openAtLogin: true });
  vi.mocked(about.setOpenAtLogin).mockResolvedValue({ desktop: true, openAtLogin: false });
  const user = userEvent.setup();
  render(<SettingsModal onClose={vi.fn()} />);
  const box = await screen.findByRole('checkbox', { name: LABEL });
  expect(box).toBeChecked();
  await user.click(box);
  expect(about.setOpenAtLogin).toHaveBeenCalledWith(false);
  await waitFor(() => expect(box).not.toBeChecked());
});
