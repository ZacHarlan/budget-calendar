import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { RecurringRuleForm } from '../../src/components/recurring/RecurringRuleForm';
import { createAccount } from '../../src/db/accountRepo';
import { listRules } from '../../src/db/recurringRepo';
import type { Account } from '../../src/types';
import { db } from '../support/testDb';

let account: Account;
beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  const id = await createAccount({ name: 'Checking', startingBalanceCents: 0, startingBalanceDate: '2026-09-01', createdAt: '' });
  account = { id, name: 'Checking', startingBalanceCents: 0, startingBalanceDate: '2026-09-01', createdAt: '' };
});

describe('RecurringRuleForm', () => {
  test('creates a quarterly bill, with its category picked from the list', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<RecurringRuleForm accounts={[account]} defaultAccountId={account.id} onClose={onClose} />);

    await user.type(screen.getByPlaceholderText('e.g. Paycheck'), 'Car insurance');
    await user.type(screen.getByPlaceholderText('0.00'), '412.50');
    const category = screen.getByLabelText(/category/i);
    expect(category.tagName).toBe('SELECT');
    await user.selectOptions(category, 'Insurance');

    await user.selectOptions(screen.getByLabelText('Frequency'), 'everyNMonths');
    await user.selectOptions(screen.getByLabelText('Repeat every'), '3');
    const day = screen.getByLabelText('Day of month');
    await user.clear(day);
    await user.type(day, '15');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect((await listRules())[0]).toMatchObject({
      description: 'Car insurance',
      amountCents: -41_250,
      category: 'Insurance',
      frequency: { kind: 'everyNMonths', months: 3, day: 15 },
    });
  });

  test('an existing yearly rule reopens with its cadence selected', () => {
    render(
      <RecurringRuleForm
        accounts={[account]}
        existingRule={{
          id: 1, accountId: account.id!, description: 'Renewal', amountCents: -12_000, category: 'Subscriptions & Streaming',
          frequency: { kind: 'everyNMonths', months: 12, day: 3 }, startDate: '2026-02-03', createdAt: '',
        }}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByLabelText('Frequency')).toHaveValue('everyNMonths');
    expect(screen.getByLabelText('Repeat every')).toHaveValue('12');
    expect(screen.getByLabelText('Day of month')).toHaveValue(3); // a number input
    expect(within(screen.getByLabelText(/category/i)).getByRole('option', { name: 'Subscriptions & Streaming' })).toBeInTheDocument();
  });
});

describe('RecurringRuleForm — a category not on the list', () => {
  test('REGRESSION: an existing rule keeps showing its own category, and it can be cleared', async () => {
    const user = userEvent.setup();
    const { createRule } = await import('../../src/db/recurringRepo');
    const id = await createRule({ accountId: account.id!, description: 'Party fund', amountCents: -5_000, category: 'Party supplies', frequency: { kind: 'monthlyDay', day: 5 }, startDate: '2026-09-05', createdAt: '' });
    const rule = (await listRules()).find((r) => r.id === id)!;
    render(<RecurringRuleForm accounts={[account]} existingRule={rule} onClose={vi.fn()} />);

    const category = screen.getByLabelText(/category/i) as HTMLSelectElement;
    expect(category).toHaveValue('Party supplies');
    expect(within(category).getByRole('option', { name: 'Party supplies' })).toBeInTheDocument();

    await user.selectOptions(category, '');
    await user.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(async () => expect((await listRules()).find((r) => r.id === id)?.category).toBeUndefined());
  });
});
