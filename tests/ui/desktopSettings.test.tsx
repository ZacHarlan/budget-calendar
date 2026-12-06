import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { SettingsModal } from '../../src/components/settings/SettingsModal';
import * as about from '../../src/db/aboutRepo';
import { getSettings, saveSettings } from '../../src/db/settingsRepo';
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

const NOTIFY = /Show a notification on this computer/;

test('anywhere but the desktop app there is no notification switch', async () => {
  vi.mocked(about.getDesktop).mockResolvedValue({ desktop: false, notifications: false });
  render(<SettingsModal onClose={vi.fn()} section="email" />);
  await screen.findByRole('heading', { name: 'Email alerts' });
  await waitFor(() => expect(about.getDesktop).toHaveBeenCalled());
  expect(screen.queryByRole('checkbox', { name: NOTIFY })).toBeNull();
  // With email off, what to watch for stays greyed out.
  expect(screen.getByRole('checkbox', { name: 'Bills due tomorrow' })).toBeDisabled();
});

test('in the desktop app: notifications are on by default with no email set up, and what to watch for can be chosen', async () => {
  vi.mocked(about.getDesktop).mockResolvedValue({ desktop: true, openAtLogin: true, notifications: true });
  const user = userEvent.setup();
  render(<SettingsModal onClose={vi.fn()} section="email" />);
  const box = await screen.findByRole('checkbox', { name: NOTIFY });
  expect(box).toBeChecked();
  expect(screen.getByRole('checkbox', { name: 'Bills due tomorrow' })).toBeEnabled();
  // The Monday summary is an email: it waits for the email switch.
  expect(screen.getByRole('checkbox', { name: /^Monday summary \(sent/ })).toBeDisabled();

  await user.click(screen.getByRole('checkbox', { name: 'Bills due tomorrow' }));
  await user.click(box);
  expect(screen.getByRole('checkbox', { name: 'Bills due tomorrow' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(async () => expect((await getSettings()).alerts).toMatchObject({ enabled: false, notifications: false, billsDue: false }));
});
