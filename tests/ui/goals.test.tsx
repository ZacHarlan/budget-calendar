import { render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { GoalsCard } from '../../src/components/forecast/GoalsCard';
import { RecurringManager } from '../../src/components/recurring/RecurringManager';
import { createAccount } from '../../src/db/accountRepo';
import { createRule, listRules } from '../../src/db/recurringRepo';
import { useMonthData } from '../../src/hooks/useMonthData';
import { useSafeToSpend } from '../../src/hooks/useSafeToSpend';
import { addDaysISO, monthStartISO, todayISO } from '../../src/services/dateUtils';
import { goalRule, planGoals } from '../../src/services/goals';
import type { Account } from '../../src/types';
import { getTestBackend } from '../support/backend';
import { db } from '../support/testDb';

const today = todayISO();
/** About seven months out, on a day every month has: the fixture works on any day of the year. */
const ahead = (() => {
  for (let days = 210; ; days += 1) {
    const date = addDaysISO(today, days);
    if (Number(date.slice(8)) <= 28) return date;
  }
})();

let checking: number;
beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  checking = await createAccount({ name: 'Checking', startingBalanceCents: 500_000, startingBalanceDate: today, createdAt: '' });
  await createAccount({ name: 'Rewards Card', kind: 'debt', startingBalanceCents: -50_000, startingBalanceDate: today, createdAt: '' });
});

const addGoal = (name: string, date = ahead, targetCents = 300_000) =>
  createRule({ ...goalRule({ name, targetCents, date, accountId: checking }), createdAt: new Date().toISOString() });

describe('GoalsCard', () => {
  test('add one: a name, an amount and a date, kept in an account that holds money; the card says what to set aside', async () => {
    const user = userEvent.setup();
    render(<GoalsCard />);
    await user.click(await screen.findByRole('button', { name: 'Add a goal' }));
    const form = screen.getByRole('form', { name: 'New savings goal' });
    await user.type(within(form).getByRole('textbox', { name: 'Name' }), 'Summer trip');
    await user.type(within(form).getByRole('textbox', { name: 'Amount ($)' }), '3000');
    await user.type(within(form).getByLabelText('Needed by'), ahead);
    // Only accounts that hold money: a card is not somewhere money is saved.
    expect(within(within(form).getByRole('combobox', { name: 'Kept in' })).getAllByRole('option').map((option) => option.textContent)).toEqual(['Checking']);
    await user.click(within(form).getByRole('button', { name: 'Add' }));

    await waitFor(async () => expect(await listRules()).toHaveLength(1));
    const [rule] = await listRules();
    expect(rule).toMatchObject({ description: 'Summer trip', amountCents: -300_000, accountId: checking, purpose: 'goal', startDate: ahead, endDate: ahead });
    const plan = planGoals([rule!], today);
    expect(plan.thisMonthCents).toBeGreaterThan(0);
    // The title, the bar and the line under it all say the plan's own figures.
    const card = await screen.findByRole('region', { name: `Savings goals — set aside ${dollars(plan.thisMonthCents)} this month` });
    expect(within(card).getByText('Summer trip')).toBeInTheDocument();
    expect(within(card).getByRole('img', { name: `Summer trip: ${dollars(plan.asideCents)} of $3,000.00 aside by the end of this month` })).toBeInTheDocument();
    expect(within(card).getByText(new RegExp(`^${escape(dollars(plan.thisMonthCents))} this month`))).toBeInTheDocument();
  });

  test('change the amount, then remove it', async () => {
    await addGoal('Sofa');
    const user = userEvent.setup();
    render(<GoalsCard />);
    await user.click(await screen.findByRole('button', { name: 'Edit Sofa' }));
    const amount = screen.getByRole('textbox', { name: 'Amount ($)' });
    expect(amount).toHaveValue('3000.00');
    await user.clear(amount);
    await user.type(amount, '4500');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect((await listRules())[0]).toMatchObject({ amountCents: -450_000, purpose: 'goal', startDate: ahead, endDate: ahead }));

    await user.click(await screen.findByRole('button', { name: 'Remove Sofa' }));
    await waitFor(async () => expect(await listRules()).toEqual([]));
  });

  test('a name, an amount and a day after today are required', async () => {
    const user = userEvent.setup();
    render(<GoalsCard />);
    await user.click(await screen.findByRole('button', { name: 'Add a goal' }));
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Give it a name');
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Sofa');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter how much it takes');
    await user.type(screen.getByRole('textbox', { name: 'Amount ($)' }), '900');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Pick the day the money is needed');
    await user.type(screen.getByLabelText('Needed by'), today);
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Pick a day after today');
    expect(await listRules()).toEqual([]);
  });

  test('a goal whose day has come asks for nothing more and can only be removed', async () => {
    const { repos } = await getTestBackend();
    await repos.createRule({ ...goalRule({ name: 'Old trip', targetCents: 100_000, date: addDaysISO(today, -3), accountId: checking }), createdAt: new Date().toISOString() });
    render(<GoalsCard />);
    expect(await screen.findByText('the day has come')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Savings goals' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit Old trip' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove Old trip' })).toBeInTheDocument();
  });
});

describe('goals elsewhere', () => {
  test('on the calendar on their day, like any planned item', async () => {
    await addGoal('Summer trip');
    const { result } = renderHook(() => useMonthData(monthStartISO(ahead), 'all'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    const day = result.current.days.find((d) => d.date === ahead)!;
    expect(day.entries.filter((entry) => entry.kind === 'occurrence').map((entry) => entry.kind === 'occurrence' && entry.occurrence.description)).toEqual(['Summer trip']);
  });

  test('safe to spend leaves the money set aside so far alone', async () => {
    const before = renderHook(() => useSafeToSpend('all'));
    await waitFor(() => expect(before.result.current).not.toBeNull());
    const without = before.result.current!.amountCents;
    before.unmount();

    await addGoal('Summer trip');
    const reserved = planGoals(await listRules(), today).asideCents;
    const after = renderHook(() => useSafeToSpend('all'));
    await waitFor(() => expect(after.result.current?.reservedCents).toBe(reserved));
    expect(after.result.current!.amountCents).toBe(without - reserved);
  });

  test('not listed among recurring bills and pay; the Recurring dialog says where they are', async () => {
    await addGoal('Summer trip');
    await createRule({ accountId: checking, description: 'Phone Co', amountCents: -8_000, frequency: { kind: 'monthlyDay', day: 10 }, startDate: '2026-01-10', createdAt: '' });
    const accounts = (await db.accounts.toArray()) as Account[];
    render(<RecurringManager accounts={accounts} onEditRule={vi.fn()} onNewRule={vi.fn()} onClose={vi.fn()} />);
    expect(await screen.findByText('Phone Co')).toBeInTheDocument();
    expect(screen.queryByText('Summer trip')).not.toBeInTheDocument();
    expect(screen.getByText(/Savings goals \(1\) are on the Forecast tab/)).toBeInTheDocument();
  });
});

function dollars(cents: number): string {
  return `$${(Math.floor(cents / 100)).toLocaleString('en-US')}.${String(cents % 100).padStart(2, '0')}`;
}
function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
