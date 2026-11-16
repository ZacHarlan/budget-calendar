import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { OccurrenceActionDialog } from '../../src/components/recurring/OccurrenceActionDialog';
import { TransactionModal } from '../../src/components/transactions/TransactionModal';
import { db } from '../support/testDb';
import { createAccount } from '../../src/db/accountRepo';
import { createRule, listExceptions } from '../../src/db/recurringRepo';
import type { Occurrence } from '../../src/types';

let ruleId: number;
let occurrence: Occurrence;

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  // Rules must belong to a real account (foreign key); ids restart at 1 per test.
  await createAccount({ name: 'Checking', startingBalanceCents: 0, startingBalanceDate: '2026-01-01', createdAt: new Date().toISOString() });
  ruleId = await createRule({
    accountId: 1,
    description: 'Rent',
    amountCents: -145_000,
    frequency: { kind: 'monthlyDay', day: 1 },
    startDate: '2026-01-01',
    createdAt: new Date().toISOString(),
  });
  occurrence = {
    ruleId,
    accountId: 1,
    date: '2026-08-01',
    originalDate: '2026-08-01',
    description: 'Rent',
    amountCents: -145_000,
    isOverride: false,
  };
});

describe('OccurrenceActionDialog', () => {
  test('offers occurrence-vs-series choices for edit and delete', () => {
    render(
      <OccurrenceActionDialog occurrence={occurrence} onEditOccurrence={vi.fn()} onEditSeries={vi.fn()} onClose={vi.fn()} />,
    );
    expect(screen.getByRole('button', { name: 'Edit this occurrence only' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit entire series' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete this occurrence only' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete entire series' })).toBeInTheDocument();
  });

  test('deleting this occurrence only stores a skip exception; the rule survives', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <OccurrenceActionDialog occurrence={occurrence} onEditOccurrence={vi.fn()} onEditSeries={vi.fn()} onClose={onClose} />,
    );
    await user.click(screen.getByRole('button', { name: 'Delete this occurrence only' }));
    await user.click(screen.getByRole('button', { name: 'Delete occurrence' })); // confirm

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(await listExceptions()).toEqual([
      expect.objectContaining({ ruleId, originalDate: '2026-08-01', kind: 'skip' }),
    ]);
    expect(await db.recurringRules.count()).toBe(1); // series untouched
  });

  test('deleting the entire series removes the rule after confirmation', async () => {
    const user = userEvent.setup();
    render(
      <OccurrenceActionDialog occurrence={occurrence} onEditOccurrence={vi.fn()} onEditSeries={vi.fn()} onClose={vi.fn()} />,
    );
    await user.click(screen.getByRole('button', { name: 'Delete entire series' }));
    await user.click(screen.getByRole('button', { name: 'Delete series' }));
    await waitFor(async () => expect(await db.recurringRules.count()).toBe(0));
  });
});

describe('TransactionModal in editOccurrence mode', () => {
  test('saving writes an override exception instead of mutating the rule', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<TransactionModal mode={{ kind: 'editOccurrence', occurrence }} accounts={[]} onClose={onClose} />);

    expect(screen.getByText(/editing this occurrence only/i)).toBeInTheDocument();
    const amount = screen.getByPlaceholderText('0.00');
    await user.clear(amount);
    await user.type(amount, '1500');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const exceptions = await listExceptions();
    expect(exceptions).toHaveLength(1);
    expect(exceptions[0]).toMatchObject({
      ruleId,
      originalDate: '2026-08-01',
      kind: 'override',
      override: expect.objectContaining({ amountCents: -150_000, description: 'Rent' }),
    });
    // The rule itself is untouched.
    expect((await db.recurringRules.get(ruleId))?.amountCents).toBe(-145_000);
  });
});
