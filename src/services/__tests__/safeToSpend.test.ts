import { describe, expect, test } from 'vitest';
import type { Account, EnrichedTransaction, RecurringRule } from '../../types';
import { safeToSpend } from '../safeToSpend';

const TODAY = '2026-09-24';
const account = (id: number, balance: number, kind?: Account['kind']): Account => ({
  id, name: `A${id}`, startingBalanceCents: balance, startingBalanceDate: TODAY, createdAt: '', ...(kind && { kind }),
});
let ruleId = 1;
const rule = (description: string, amountCents: number, day: number, category?: string, accountId = 1): RecurringRule => ({
  id: ruleId++, accountId, description, amountCents, frequency: { kind: 'monthlyDay', day }, startDate: '2026-01-01', createdAt: '',
  ...(category && { category }),
});
const run = (accounts: Account[], rules: RecurringRule[], extra: { transactions?: EnrichedTransaction[]; threshold?: number; accountIds?: Set<number> } = {}) =>
  safeToSpend({ accounts, transactions: extra.transactions ?? [], rules, exceptions: [], today: TODAY, thresholdCents: extra.threshold ?? 10_000, accountIds: extra.accountIds });

describe('safeToSpend', () => {
  test('what is left above the threshold after the bills due before the next paycheck', () => {
    const result = run([account(1, 300_000)], [rule('Rent', -150_000, 28), rule('Paycheck', 250_000, 1, 'Income')]);
    // $3,000 − $1,500 rent on the 28th = $1,500 low; minus the $100 threshold.
    expect(result).toMatchObject({ applicable: true, amountCents: 140_000, lowDate: '2026-09-28', untilDate: '2026-10-01' });
    expect(result.nextIncome).toEqual({ date: '2026-10-01', description: 'Paycheck', amountCents: 250_000 });
  });

  test('bills after payday do not count against today', () => {
    const result = run([account(1, 300_000)], [rule('Paycheck', 250_000, 1, 'Income'), rule('Mortgage', -400_000, 12)]);
    expect(result.amountCents).toBe(290_000); // the mortgage lands after the paycheck
  });

  test('never negative: short means nothing spare, with the low reported', () => {
    const result = run([account(1, 50_000)], [rule('Rent', -150_000, 28), rule('Paycheck', 250_000, 1, 'Income')]);
    expect(result).toMatchObject({ amountCents: 0, lowBalanceCents: -100_000, lowDate: '2026-09-28' });
  });

  test('everyday spending is not subtracted — it is what the number is for', () => {
    const shopping = Array.from({ length: 6 }, (_, i) => ({
      id: i + 1, accountId: 1, date: `2026-09-0${i + 1}`, description: `SHOP ${i}`, amountCents: -40_000, source: 'simplefin' as const, createdAt: '',
      merchant: `Shop ${i}`, effectiveCategory: 'Shopping',
    }));
    const withHistory = run([account(1, 300_000)], [rule('Paycheck', 250_000, 1, 'Income')], { transactions: shopping });
    expect(withHistory.amountCents).toBe(290_000);
  });

  test('a card payment due before payday is a real outflow, but not the next "income"', () => {
    const result = run([account(1, 300_000)], [rule('Refund transfer', 50_000, 26, 'Transfers'), rule('Paycheck', 250_000, 1, 'Income')]);
    expect(result.nextIncome?.description).toBe('Paycheck');
  });

  test('only accounts that hold money count; with only a card in view it does not apply', () => {
    expect(run([account(2, -1_200_000)], [], { accountIds: new Set([2]) })).toMatchObject({ applicable: false });
    // "All combined" uses the deposit accounts and ignores the card's balance.
    const combined = run([account(1, 300_000), account(2, -1_200_000)], [rule('Paycheck', 250_000, 1, 'Income')]);
    expect(combined.amountCents).toBe(290_000);
  });

  test('with no paycheck in sight, it looks a month ahead', () => {
    const result = run([account(1, 300_000)], [rule('Rent', -150_000, 15)]);
    expect(result.untilDate).toBe('2026-10-24');
    expect(result.nextIncome).toBeUndefined();
    expect(result.amountCents).toBe(140_000);
  });

  test('REGRESSION: a few cents of savings interest is not "the next paycheck"', () => {
    const rules = [rule('Rent', -200_000, 1), rule('Payroll', 250_000, 15, 'Income'), rule('Interest Paid', 40, 28, 'Income')];
    const result = run([account(1, 300_000)], rules);
    // $3,000 + $0.40 interest on the 28th − $2,000 rent on Oct 1 − $100 threshold: the rent before payday still counts.
    expect(result).toMatchObject({ amountCents: 90_040, untilDate: '2026-10-15' });
    expect(result.nextIncome?.description).toBe('Payroll');
  });

  test('REGRESSION: a small weekly transfer in is not payday either', () => {
    const weekly: RecurringRule = { id: ruleId++, accountId: 1, description: 'Pat Venmo', amountCents: 2_000, frequency: { kind: 'weekly', intervalWeeks: 1 }, startDate: '2026-09-25', createdAt: '' };
    const result = run([account(1, 300_000)], [rule('Rent', -200_000, 1), rule('Payroll', 250_000, 15, 'Income'), weekly]);
    expect(result.nextIncome?.description).toBe('Payroll');
    expect(result.amountCents).toBe(90_000 + 2_000); // the one transfer before Oct 1 (Sep 25) still lands
  });

  test("a second earner's smaller paycheck is still a payday", () => {
    const rules = [rule('Rent', -200_000, 12), rule('Pay A', 400_000, 15, 'Income'), rule('Pay B', 150_000, 1, 'Income')];
    const result = run([account(1, 300_000)], rules);
    expect(result.nextIncome?.description).toBe('Pay B');
    expect(result.untilDate).toBe('2026-10-01');
  });

  test('a once-a-year bonus is not the paycheck', () => {
    const bonus: RecurringRule = { id: ruleId++, accountId: 1, description: 'Bonus', amountCents: 1_000_000, frequency: { kind: 'everyNMonths', months: 12, day: 5 }, startDate: '2025-10-05', createdAt: '', category: 'Income' };
    const result = run([account(1, 300_000)], [rule('Payroll', 250_000, 15, 'Income'), bonus]);
    expect(result.nextIncome?.description).toBe('Payroll');
  });
});

