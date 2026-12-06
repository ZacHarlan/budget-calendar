import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dirname } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import { SettingsModal } from '../../src/components/settings/SettingsModal';
import * as aboutRepo from '../../src/db/aboutRepo';
import { saveSettings } from '../../src/db/settingsRepo';
import { APP_VERSION } from '../../server/version';
import { getTestBackend } from '../support/backend';
import { db } from '../support/testDb';

// The real calls, with a way to make one fail.
vi.mock('../../src/db/aboutRepo', async (original) => {
  const actual = await original<typeof import('../../src/db/aboutRepo')>();
  return { ...actual, getAbout: vi.fn(actual.getAbout) };
});

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await saveSettings({ lowBalanceThresholdCents: 10_000, setupDone: true });
});

test('Settings › About: the version and the data folder; Copy diagnostics copies the report and shows what was copied', async () => {
  // userEvent stands in its own clipboard.
  const user = userEvent.setup();
  render(<SettingsModal onClose={vi.fn()} section="about" />);
  expect(await screen.findByText(APP_VERSION)).toBeInTheDocument();
  expect(screen.getByText(dirname((await getTestBackend()).envPath))).toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: 'Copy diagnostics' }));
  expect(await screen.findByText(/Copied — paste it/)).toBeInTheDocument();
  const copied = await navigator.clipboard.readText();
  expect(copied).toMatch(new RegExp(`^Budget Calendar ${APP_VERSION.replace(/\./g, '\\.')}\\n`));
  expect(screen.getByLabelText('Diagnostics')).toHaveTextContent('Recent problems');
});

test('REGRESSION: when About can’t be loaded it says so (and offers to try again) — never “Checking…” for ever', async () => {
  vi.mocked(aboutRepo.getAbout).mockRejectedValueOnce(new Error('Budget Calendar isn’t answering. If it was closed, open it again.'));
  const user = userEvent.setup();
  render(<SettingsModal onClose={vi.fn()} section="about" />);
  expect(await screen.findByText(/About couldn’t be loaded: Budget Calendar isn’t answering/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText(APP_VERSION)).toBeInTheDocument();
});
