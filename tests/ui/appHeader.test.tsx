import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';
import { AppHeader } from '../../src/components/layout/AppHeader';
import { monthStartISO, todayISO } from '../../src/services/dateUtils';

function renderHeader(overrides: Partial<Parameters<typeof AppHeader>[0]> = {}) {
  const props = {
    monthAnchor: '2026-07-01',
    accounts: [],
    filter: 'all' as const,
    filterLabel: 'All combined',
    onMonthChange: vi.fn(),
    onFilterChange: vi.fn(),
    onSyncBank: vi.fn(),
    onManageAccounts: vi.fn(),
    onManageRecurring: vi.fn(),
    onOpenSettings: vi.fn(),
    view: 'calendar' as const,
    onViewChange: vi.fn(),
    ...overrides,
  };
  const utils = render(<AppHeader {...props} />);
  return { ...props, ...utils };
}

describe('AppHeader — the calendar row', () => {
  test('prev/next move one month either way', async () => {
    const user = userEvent.setup();
    const props = renderHeader();
    await user.click(screen.getByRole('button', { name: 'Previous month' }));
    expect(props.onMonthChange).toHaveBeenCalledWith('2026-06-01');
    await user.click(screen.getByRole('button', { name: 'Next month' }));
    expect(props.onMonthChange).toHaveBeenCalledWith('2026-08-01');
  });

  test('Today returns to the current month', async () => {
    const user = userEvent.setup();
    const props = renderHeader({ monthAnchor: '2031-01-01' });
    await user.click(screen.getByRole('button', { name: 'Today' }));
    expect(props.onMonthChange).toHaveBeenCalledWith(monthStartISO(todayISO()));
  });

  test('month-year picker steps years and jumps to a chosen month', async () => {
    const user = userEvent.setup();
    const props = renderHeader();
    await user.click(screen.getByRole('button', { name: 'July 2026' }));
    const picker = screen.getByRole('dialog', { name: 'Pick month and year' });
    expect(picker).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Next year' }));
    expect(props.onMonthChange).toHaveBeenCalledWith('2027-07-01');

    await user.click(screen.getByRole('button', { name: 'Nov' }));
    expect(props.onMonthChange).toHaveBeenCalledWith('2026-11-01');
  });

  test('Sync bank button opens bank sync', async () => {
    const user = userEvent.setup();
    const props = renderHeader();
    await user.click(screen.getByRole('button', { name: 'Sync bank' }));
    expect(props.onSyncBank).toHaveBeenCalled();
  });


  test('shows what is safe to spend until payday, with the reasoning on hover', () => {
    renderHeader({
      safeToSpend: {
        applicable: true, amountCents: 41_250, untilDate: '2026-10-03', lowDate: '2026-09-28', lowBalanceCents: 51_250, thresholdCents: 10_000,
        nextIncome: { date: '2026-10-03', description: 'Acme Corp', amountCents: 250_000 },
      },
    });
    const chip = screen.getByRole('status', { name: 'Safe to spend' });
    expect(chip).toHaveTextContent('Safe to spend $412.50 until Sat, Oct 3');
    expect(chip.getAttribute('title')).toMatch(/before Acme Corp arrives is \$512\.50/);
  });

  test('when short it says so plainly, with the low point', () => {
    renderHeader({
      safeToSpend: { applicable: true, amountCents: 0, untilDate: '2026-10-03', lowDate: '2026-09-28', lowBalanceCents: -42_000, thresholdCents: 10_000 },
    });
    expect(screen.getByRole('status', { name: 'Safe to spend' })).toHaveTextContent(/Nothing spare until Sat, Oct 3.*low of −\$420\.00 on Mon, Sep 28/);
  });

  test('is hidden when it does not apply, and off the calendar view', () => {
    const { unmount } = renderHeader({ safeToSpend: { applicable: false, amountCents: 0, untilDate: '', lowDate: '', lowBalanceCents: 0, thresholdCents: 0 } });
    expect(screen.queryByRole('status', { name: 'Safe to spend' })).not.toBeInTheDocument();
    unmount();
    renderHeader({ view: 'spending', safeToSpend: { applicable: true, amountCents: 1, untilDate: '2026-10-03', lowDate: '2026-10-01', lowBalanceCents: 1, thresholdCents: 0 } });
    expect(screen.queryByRole('status', { name: 'Safe to spend' })).not.toBeInTheDocument();
  });


  test('account filter: All combined, one account ("Only"), or several (tick boxes); at least one stays ticked', async () => {
    const user = userEvent.setup();
    const accounts = ['Checking', 'Savings', 'Northwind Card'].map((name, index) => ({ id: index + 1, name, startingBalanceCents: 0, startingBalanceDate: '2026-01-01', createdAt: '' }));
    const props = renderHeader({ accounts });
    const picker = () => within(screen.getByRole('dialog', { name: 'Account filter' }));

    await user.click(screen.getByRole('button', { name: 'Accounts: All combined' }));
    expect(picker().getByRole('button', { name: 'All combined' })).toHaveAttribute('aria-pressed', 'true');
    expect(picker().getAllByRole('checkbox').map((box) => (box as HTMLInputElement).checked)).toEqual([true, true, true]);
    // Untick one: the other two; the panel stays open for more.
    await user.click(picker().getByRole('checkbox', { name: 'Savings' }));
    expect(props.onFilterChange).toHaveBeenLastCalledWith([1, 3]);
    // Only: just that one, and the panel closes.
    await user.click(picker().getByRole('button', { name: 'Only Savings' }));
    expect(props.onFilterChange).toHaveBeenLastCalledWith([2]);
    expect(screen.queryByRole('dialog', { name: 'Account filter' })).not.toBeInTheDocument();

    props.rerender(<AppHeader {...props} filter={[2]} filterLabel="Savings" />);
    await user.click(screen.getByRole('button', { name: 'Accounts: Savings' }));
    expect(picker().getByRole('checkbox', { name: 'Savings' })).toBeDisabled();
    await user.click(picker().getByRole('checkbox', { name: 'Checking' }));
    expect(props.onFilterChange).toHaveBeenLastCalledWith([1, 2]);
    await user.click(picker().getByRole('button', { name: 'All combined' }));
    expect(props.onFilterChange).toHaveBeenLastCalledWith('all');

    // Escape closes it and puts focus back on the button.
    await user.click(screen.getByRole('button', { name: 'Accounts: Savings' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Account filter' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accounts: Savings' })).toHaveFocus();
  });
});

describe('AppHeader — sections and pages', () => {
  const main = () => within(screen.getByRole('navigation', { name: 'Main' }));

  test('four sections; the current one is marked, and its pages are tabs underneath', async () => {
    const user = userEvent.setup();
    const props = renderHeader({ view: 'budgets' });
    expect(main().getAllByRole('button').map((button) => button.textContent)).toEqual(['Calendar', 'Reports', 'Plan', 'Chat']);
    expect(main().getByRole('button', { name: 'Reports' })).toHaveAttribute('aria-current', 'page');
    const pages = within(screen.getByRole('navigation', { name: 'Reports pages' }));
    expect(pages.getAllByRole('button').map((button) => button.textContent)).toEqual(['Spending', 'Budgets', 'Debt burn-down', 'Net worth', 'Year in review', 'Subscriptions', 'Receipts']);
    expect(pages.getByRole('button', { name: 'Budgets' })).toHaveAttribute('aria-current', 'page');
    await user.click(pages.getByRole('button', { name: 'Subscriptions' }));
    expect(props.onViewChange).toHaveBeenLastCalledWith('subscriptions');
    // The calendar's own row only shows on the calendar.
    expect(screen.queryByRole('button', { name: 'Previous month' })).not.toBeInTheDocument();
  });

  test('a section opens on its first page, then on the page last used in it', async () => {
    const user = userEvent.setup();
    const { rerender, ...props } = renderHeader();
    await user.click(main().getByRole('button', { name: 'Plan' }));
    expect(props.onViewChange).toHaveBeenLastCalledWith('forecast');

    rerender(<AppHeader {...props} view="burndown" />);
    rerender(<AppHeader {...props} view="calendar" />);
    await user.click(main().getByRole('button', { name: 'Reports' }));
    expect(props.onViewChange).toHaveBeenLastCalledWith('burndown');
    // A one-page section has no row of tabs.
    rerender(<AppHeader {...props} view="chat" />);
    expect(screen.queryByRole('navigation', { name: 'Chat pages' })).not.toBeInTheDocument();
  });

  test('the ⋯ menu holds Accounts, Recurring, Settings and Demo mode; Escape or a choice closes it', async () => {
    const user = userEvent.setup();
    const onToggleDemo = vi.fn();
    const props = renderHeader({ onToggleDemo });
    const more = screen.getByRole('button', { name: 'More' });
    await user.click(more);
    const menu = screen.getByRole('menu', { name: 'More' });
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Accounts', 'Recurring', 'Settings']);
    expect(within(menu).getByRole('menuitem', { name: 'Accounts' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(more).toHaveFocus();

    await user.click(more);
    await user.click(screen.getByRole('menuitem', { name: 'Recurring' }));
    expect(props.onManageRecurring).toHaveBeenCalled();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    await user.click(more);
    const demo = screen.getByRole('menuitemcheckbox', { name: /Demo mode/ });
    expect(demo).toHaveAttribute('aria-checked', 'false');
    await user.click(demo);
    expect(onToggleDemo).toHaveBeenCalled();
  });

  test('demo mode shows in the header, and turns off from there', async () => {
    const user = userEvent.setup();
    const onToggleDemo = vi.fn();
    renderHeader({ demo: true, onToggleDemo });
    await user.click(screen.getByRole('button', { name: 'Demo on' }));
    expect(onToggleDemo).toHaveBeenCalled();
  });
});

