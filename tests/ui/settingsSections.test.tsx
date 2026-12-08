import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { App } from '../../src/App';
import { SettingsModal } from '../../src/components/settings/SettingsModal';
import { createAccount } from '../../src/db/accountRepo';
import { getSettings, saveSettings } from '../../src/db/settingsRepo';
import { accountButton, fromMenu, goTo } from '../support/navigate';
import { db } from '../support/testDb';

/**
 * Settings, one section at a time (findability): a list of sections, one
 * shown, still one form — and every screen that sends people to Settings
 * opens it at the section it means.
 */

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});

const sections = () => screen.getByRole('tablist', { name: 'Settings sections' });
const tab = (name: string) => within(sections()).getByRole('tab', { name });
const shownPanels = () => screen.getAllByRole('tabpanel').map((panel) => panel.getAttribute('aria-labelledby'));

describe('Settings sections', () => {
  test('a list of sections, one shown at a time; General first', async () => {
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} />);
    await screen.findByRole('tablist', { name: 'Settings sections' });
    expect(within(sections()).getAllByRole('tab').map((each) => each.textContent)).toEqual(
      expect.arrayContaining(['General', 'Bank', 'AI', 'Chat & Cal', 'Email alerts', 'Shop Local', 'Your data', 'About']),
    );
    expect(tab('General')).toHaveAttribute('aria-selected', 'true');
    // Only the chosen section is on screen (hidden ones aren't in the accessibility tree).
    expect(shownPanels()).toEqual(['settings-tab-general']);
    expect(screen.getByRole('textbox', { name: 'Low balance threshold ($)' })).toBeInTheDocument();

    await user.click(tab('Bank'));
    expect(tab('Bank')).toHaveAttribute('aria-selected', 'true');
    expect(shownPanels()).toEqual(['settings-tab-bank']);
    expect(screen.queryByRole('textbox', { name: 'Low balance threshold ($)' })).not.toBeInTheDocument();
  });

  test('it is still one form: a change in one section survives looking at another, and Save keeps them all', async () => {
    await saveSettings({ lowBalanceThresholdCents: 25_000 });
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<SettingsModal onClose={onClose} />);
    const threshold = await screen.findByRole('textbox', { name: 'Low balance threshold ($)' });
    await user.clear(threshold);
    await user.type(threshold, '1200');

    await user.click(tab('Chat & Cal'));
    await user.type(screen.getByRole('textbox', { name: 'Chat instructions' }), 'Keep it short.');
    await user.click(tab('General'));
    expect(screen.getByRole('textbox', { name: 'Low balance threshold ($)' })).toHaveValue('1200');

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect(await getSettings()).toMatchObject({ lowBalanceThresholdCents: 120_000, chatInstructions: 'Keep it short.' }));
    expect(onClose).toHaveBeenCalled();
  });

  test('a problem in another section opens that section, so what to fix is on screen', async () => {
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} />);
    const threshold = await screen.findByRole('textbox', { name: 'Low balance threshold ($)' });
    await user.clear(threshold);
    await user.type(threshold, 'lots');
    await user.click(tab('About'));

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/low balance threshold as a dollar amount/i);
    expect(tab('General')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('textbox', { name: 'Low balance threshold ($)' })).toBeVisible();
  });

  test('arrow keys, Home and End move between sections (one tab stop for the list)', async () => {
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} />);
    await screen.findByRole('tablist', { name: 'Settings sections' });
    expect(within(sections()).getAllByRole('tab').filter((each) => each.tabIndex === 0)).toHaveLength(1);

    tab('General').focus();
    await user.keyboard('{ArrowDown}');
    expect(tab('Bank')).toHaveFocus();
    expect(tab('Bank')).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{End}');
    expect(tab('About')).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(tab('General')).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(tab('About')).toHaveFocus();
    await user.keyboard('{Home}');
    expect(tab('General')).toHaveFocus();
  });

  test('the chat goes by the name it was given: its section, its fields and its picture', async () => {
    await saveSettings({ lowBalanceThresholdCents: 25_000, cal: { name: 'Penny', style: 'warm', motion: 'still' } });
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="chat" />);
    expect(await screen.findByRole('tab', { name: 'Chat & Penny' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('heading', { name: 'Chat & Penny' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Penny, who answers in the chat' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Penny’s picture' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /^Show Penny around the app/ })).toBeInTheDocument();
    expect(screen.queryByText(/\bCal\b/)).not.toBeInTheDocument();

    // While the name is being typed the fields follow it; the section keeps the saved name until Save.
    const name = within(screen.getByRole('group', { name: 'Penny, who answers in the chat' })).getByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'Sol');
    expect(screen.getByRole('group', { name: 'Sol, who answers in the chat' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Chat & Penny' })).toBeInTheDocument();
  });

  test('opens at the section it is asked for', async () => {
    render(<SettingsModal onClose={vi.fn()} section="email" />);
    await screen.findByRole('tablist', { name: 'Settings sections' });
    expect(tab('Email alerts')).toHaveAttribute('aria-selected', 'true');
    expect(shownPanels()).toEqual(['settings-tab-email']);
  });

  test('Accounts: listed only where the dialog can be opened; with changes on screen it saves them first', async () => {
    const { unmount } = render(<SettingsModal onClose={vi.fn()} />);
    await screen.findByRole('tablist', { name: 'Settings sections' });
    expect(within(sections()).queryByRole('tab', { name: 'Accounts' })).not.toBeInTheDocument();
    unmount();

    await saveSettings({ lowBalanceThresholdCents: 25_000 });
    const user = userEvent.setup();
    const onManageAccounts = vi.fn();
    render(<SettingsModal onClose={vi.fn()} onManageAccounts={onManageAccounts} />);
    const threshold = await screen.findByRole('textbox', { name: 'Low balance threshold ($)' });
    await user.clear(threshold);
    await user.type(threshold, '800');
    await user.click(tab('Accounts'));
    await user.click(screen.getByRole('button', { name: 'Save and open Accounts' }));
    await waitFor(() => expect(onManageAccounts).toHaveBeenCalledOnce());
    expect(await getSettings()).toMatchObject({ lowBalanceThresholdCents: 80_000 });
  });
});

describe('the way to Settings, from where it is needed', () => {
  const seedAccount = () =>
    createAccount({ name: 'Northwind Checking', startingBalanceCents: 100_000, startingBalanceDate: '2026-07-01', createdAt: new Date().toISOString() });

  test('renaming an account: from the account filter, and from Settings › Accounts', async () => {
    await seedAccount();
    await saveSettings({ lowBalanceThresholdCents: 10_000, setupDone: true });
    const user = userEvent.setup();
    render(<App />);
    await waitFor(() => expect(accountButton()).toHaveTextContent('All combined'));

    await user.click(accountButton());
    await user.click(within(screen.getByRole('dialog', { name: 'Account filter' })).getByRole('button', { name: 'Rename or manage accounts…' }));
    const accounts = await screen.findByRole('dialog', { name: 'Accounts' });
    expect(within(accounts).getByText('Northwind Checking')).toBeInTheDocument();
    await user.click(within(accounts).getByRole('button', { name: 'Close dialog' }));

    await fromMenu(user, 'Settings');
    await user.click(await screen.findByRole('tab', { name: 'Accounts' }));
    await user.click(screen.getByRole('button', { name: 'Open Accounts' }));
    expect(await screen.findByRole('dialog', { name: 'Accounts' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Settings' })).not.toBeInTheDocument();
  });

  test('the chat’s Instructions button opens Settings at Chat & Cal', async () => {
    await seedAccount();
    await saveSettings({ lowBalanceThresholdCents: 10_000, setupDone: true });
    const user = userEvent.setup();
    render(<App />);
    await goTo(user, 'Chat');
    await user.click(await screen.findByRole('button', { name: 'Instructions' }));
    expect(await screen.findByRole('tab', { name: 'Chat & Cal' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('textbox', { name: 'Chat instructions' })).toBeInTheDocument();
  });

  test('Receipts without an AI service: Set up AI opens Settings at AI', async () => {
    await seedAccount();
    await saveSettings({ lowBalanceThresholdCents: 10_000, setupDone: true });
    const user = userEvent.setup();
    render(<App />);
    await goTo(user, 'Reports', 'Receipts');
    await user.click(await screen.findByRole('button', { name: 'Set up AI' }));
    expect(await screen.findByRole('tab', { name: 'AI' })).toHaveAttribute('aria-selected', 'true');
  });
});
