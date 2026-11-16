import { screen, within } from '@testing-library/react';
import type userEvent from '@testing-library/user-event';

type User = ReturnType<typeof userEvent.setup>;

/** Goes to a section in the header ("Reports"), and to one of its pages ("Budgets") when given. */
export async function goTo(user: User, section: 'Calendar' | 'Reports' | 'Plan' | 'Chat', page?: string): Promise<void> {
  await user.click(within(await screen.findByRole('navigation', { name: 'Main' })).getByRole('button', { name: section }));
  if (page) await user.click(within(await screen.findByRole('navigation', { name: `${section} pages` })).getByRole('button', { name: page }));
}

/** Picks an item from the header's ⋯ menu ("Accounts", "Settings", "Demo mode"). */
export async function fromMenu(user: User, item: string): Promise<void> {
  await user.click(await screen.findByRole('button', { name: 'More' }));
  const menu = screen.getByRole('menu', { name: 'More' });
  await user.click(within(menu).queryByRole('menuitem', { name: item }) ?? within(menu).getByRole('menuitemcheckbox', { name: item }));
}

/** The header's account selector button; its text is the selection ("All combined", a name, "2 accounts"). */
export const accountButton = (): HTMLElement => screen.getByRole('button', { name: /^Accounts: / });

/** Opens the account selector and picks: 'All combined', `only` one account, or ticks/unticks `toggle` boxes. */
export async function pickAccounts(user: User, pick: 'All combined' | { only: string } | { toggle: string[] }): Promise<void> {
  if (!screen.queryByRole('dialog', { name: 'Account filter' })) await user.click(accountButton());
  const picker = within(screen.getByRole('dialog', { name: 'Account filter' }));
  if (pick === 'All combined') await user.click(picker.getByRole('button', { name: 'All combined' }));
  else if ('only' in pick) await user.click(picker.getByRole('button', { name: `Only ${pick.only}` }));
  else for (const name of pick.toggle) await user.click(picker.getByRole('checkbox', { name }));
}
