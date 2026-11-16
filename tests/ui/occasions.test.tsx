import { render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { OccasionsCard } from '../../src/components/forecast/OccasionsCard';
import { RecurringManager } from '../../src/components/recurring/RecurringManager';
import { createAccount } from '../../src/db/accountRepo';
import { createRule, listRules } from '../../src/db/recurringRepo';
import { useMonthData } from '../../src/hooks/useMonthData';
import { addDaysISO, formatMonthYear, monthStartISO, todayISO } from '../../src/services/dateUtils';
import { occasionRule, planOccasions } from '../../src/services/occasions';
import type { Account } from '../../src/types';
import { db } from '../support/testDb';

const today = todayISO();
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** A date a few weeks ahead whose day exists in every month, so the fixture works on any day of the year. */
const ahead = (() => {
  for (let days = 20; ; days += 1) {
    const date = addDaysISO(today, days);
    if (Number(date.slice(8)) <= 28) return date;
  }
})();

let checking: number;
beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  checking = await createAccount({ name: 'Checking', startingBalanceCents: 300_000, startingBalanceDate: today, createdAt: '' });
  await createAccount({ name: 'Rewards Card', kind: 'debt', startingBalanceCents: -50_000, startingBalanceDate: today, createdAt: '' });
});

const addOccasion = (name: string, date: string, budgetCents = 30_000) =>
  createRule({ ...occasionRule({ name, month: Number(date.slice(5, 7)), day: Number(date.slice(8, 10)), budgetCents, accountId: checking }, today), createdAt: '' });

describe('OccasionsCard', () => {
  test('add one: name, date and budget, spent from an account that holds money; the card says what to set aside', async () => {
    const user = userEvent.setup();
    render(<OccasionsCard />);
    await user.click(await screen.findByRole('button', { name: 'Add an occasion' }));
    const form = screen.getByRole('form', { name: 'New occasion' });
    await user.type(within(form).getByRole('textbox', { name: 'Name' }), "Sam's birthday");
    await user.selectOptions(within(form).getByRole('combobox', { name: 'Month' }), String(Number(ahead.slice(5, 7))));
    await user.selectOptions(within(form).getByRole('combobox', { name: 'Day' }), String(Number(ahead.slice(8, 10))));
    await user.type(within(form).getByRole('textbox', { name: 'Budget ($)' }), '300');
    // Only accounts that hold money: a card is not somewhere money is set aside and spent from.
    expect(within(within(form).getByRole('combobox', { name: 'Spent from' })).getAllByRole('option').map((o) => o.textContent)).toEqual(['Checking']);
    await user.click(within(form).getByRole('button', { name: 'Add' }));

    await waitFor(async () => expect(await listRules()).toHaveLength(1));
    const [rule] = await listRules();
    expect(rule).toMatchObject({ description: "Sam's birthday", amountCents: -30_000, accountId: checking, purpose: 'occasion', frequency: { kind: 'everyNMonths', months: 12 } });
    const plan = planOccasions([rule!], today);
    const fundMonth = formatMonthYear(`${plan.upcoming[0]!.fundMonth}-01`);
    // Its $300 goes aside the month before: this month when that has begun, otherwise it is the next set-aside.
    const title = plan.thisMonthCents > 0 ? 'Occasions — set aside $300.00 this month' : `Occasions — next set-aside: $300.00 in ${fundMonth}`;
    expect(await screen.findByRole('region', { name: title })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'When to set money aside' })).toHaveTextContent(`${fundMonth}: $300.00 — Sam's birthday`);
    expect(screen.getByText("Sam's birthday")).toBeInTheDocument();
    expect(screen.getByText(`${MONTHS[Number(ahead.slice(5, 7)) - 1]} ${Number(ahead.slice(8, 10))}`, { exact: false })).toBeInTheDocument();
  });

  test('change the budget, then remove it', async () => {
    await addOccasion('Anniversary', ahead);
    const user = userEvent.setup();
    render(<OccasionsCard />);
    await user.click(await screen.findByRole('button', { name: 'Edit Anniversary' }));
    const budget = screen.getByRole('textbox', { name: 'Budget ($)' });
    expect(budget).toHaveValue('300.00');
    await user.clear(budget);
    await user.type(budget, '450');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect((await listRules())[0]).toMatchObject({ amountCents: -45_000, purpose: 'occasion' }));

    await user.click(await screen.findByRole('button', { name: 'Remove Anniversary' }));
    await waitFor(async () => expect(await listRules()).toEqual([]));
  });

  test('a name and a budget are required', async () => {
    const user = userEvent.setup();
    render(<OccasionsCard />);
    await user.click(await screen.findByRole('button', { name: 'Add an occasion' }));
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Give it a name');
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Anniversary');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a budget');
    expect(await listRules()).toEqual([]);
  });
});

describe('occasions elsewhere', () => {
  test('on the calendar on their day, like any planned item', async () => {
    await addOccasion("Sam's birthday", ahead);
    const { result } = renderHook(() => useMonthData(monthStartISO(ahead), 'all'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    const day = result.current.days.find((d) => d.date === ahead)!;
    expect(day.entries.filter((entry) => entry.kind === 'occurrence').map((entry) => entry.kind === 'occurrence' && entry.occurrence.description)).toEqual(["Sam's birthday"]);
  });

  test('not listed among recurring bills and pay; the Recurring dialog says where they are', async () => {
    await addOccasion("Sam's birthday", ahead);
    await createRule({ accountId: checking, description: 'Phone Co', amountCents: -8_000, frequency: { kind: 'monthlyDay', day: 10 }, startDate: '2026-01-10', createdAt: '' });
    const accounts = (await db.accounts.toArray()) as Account[];
    render(<RecurringManager accounts={accounts} onEditRule={vi.fn()} onNewRule={vi.fn()} onClose={vi.fn()} />);
    expect(await screen.findByText('Phone Co')).toBeInTheDocument();
    expect(screen.queryByText("Sam's birthday")).not.toBeInTheDocument();
    expect(screen.getByText(/Birthdays and anniversaries \(1\) are on the Forecast tab/)).toBeInTheDocument();
  });
});
