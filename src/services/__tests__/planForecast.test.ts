import { describe, expect, test } from 'vitest';
import type { Account, EnrichedTransaction, RecurringRule } from '../../types';
import { addDaysISO } from '../dateUtils';
import { analyzeHistory, kindOf, planForecast, projectPlan } from '../planForecast';

const TODAY = '2026-09-23';
let nextId = 1;

const account = (id: number, balance: number, kind?: Account['kind']): Account => ({
  id, name: `Account ${id}`, startingBalanceCents: balance, startingBalanceDate: TODAY, createdAt: '', ...(kind && { kind }),
});
const tx = (accountId: number, daysAgo: number, amountCents: number, merchant: string, category?: string): EnrichedTransaction => ({
  id: nextId++, accountId, date: addDaysISO(TODAY, -daysAgo), description: merchant.toUpperCase(), amountCents,
  source: 'simplefin', createdAt: '', merchant, ...(category !== undefined && { effectiveCategory: category }),
});
/** A paycheck into checking (1) every 14 days, and a card (2) with its own recurring charge. */
const history = [
  ...[14, 28, 42, 56, 70, 84].map((d) => tx(1, d, 250_000, 'Acme Payroll', 'Income')),
  ...[5, 35, 65].map((d) => tx(2, d, -1_599, 'Streamy', 'Subscriptions & Streaming')),
];
const base = { accounts: [account(1, 100_000), account(2, -500_000)], transactions: history, rules: [] as RecurringRule[], exceptions: [], today: TODAY, months: 3 };

describe('planForecast', () => {
  test('narrowing to one account forecasts only that account', () => {
    const checking = planForecast({ ...base, accountIds: new Set([1]) });
    expect(checking.detected.map((d) => d.description)).toEqual(['Acme Payroll']);
    expect(checking.forecast.startBalanceCents).toBe(100_000);

    const everything = planForecast(base);
    expect(everything.detected.map((d) => d.description).sort()).toEqual(['Acme Payroll', 'Streamy']);
    expect(everything.forecast.startBalanceCents).toBe(100_000 - 500_000);
  });

  test('a low point only means an overdraft when no debt account is in view', () => {
    expect(planForecast({ ...base, accountIds: new Set([1]) }).overdraftRelevant).toBe(true);
    expect(planForecast(base).overdraftRelevant).toBe(false);
    expect(planForecast({ ...base, accountIds: new Set([2]) }).overdraftRelevant).toBe(false);
  });

  test('a payee saved as a rule is not proposed again (it would be counted twice)', () => {
    const saved: RecurringRule = {
      id: 7, accountId: 1, description: 'Acme Payroll', amountCents: 250_000, frequency: { kind: 'weekly', intervalWeeks: 2 }, startDate: TODAY, createdAt: '',
    };
    const plan = planForecast({ ...base, rules: [saved], accountIds: new Set([1]) });
    expect(plan.detected).toEqual([]);
    expect(plan.forecast.months.some((m) => m.recurringIncomeCents > 0)).toBe(true); // still forecast, via the saved rule
  });

  test('a proposal turned off is listed but not projected — its money is averaged in instead', () => {
    const key = planForecast({ ...base, accountIds: new Set([1]) }).detected[0]!.key;
    const plan = planForecast({ ...base, accountIds: new Set([1]), ignoredKeys: new Set([key]) });
    expect(plan.detected).toHaveLength(1);
    expect(plan.forecast.months.every((m) => m.recurringIncomeCents === 0)).toBe(true);
    // The paychecks did arrive; with no schedule, they count as irregular income rather than vanishing.
    expect(plan.irregular.incomeCentsPerMonth).toBeGreaterThan(0);
  });

  test('committedOnly leaves out the averaged, undated part', () => {
    const noisy = { ...base, transactions: [...history, tx(1, 10, -40_000, 'Random Shop', 'Shopping')] };
    expect(planForecast({ ...noisy, accountIds: new Set([1]) }).irregular.spendCentsPerMonth).toBeGreaterThan(0);
    const committed = planForecast({ ...noisy, accountIds: new Set([1]), committedOnly: true });
    expect(committed.irregular).toMatchObject({ incomeCentsPerMonth: 0, spendCentsPerMonth: 0, internalNetCentsPerMonth: 0 });
  });

  test('kindOf trusts the stored kind and otherwise infers from the balance', () => {
    expect(kindOf(account(1, 100))).toBe('deposit');
    expect(kindOf(account(1, -100))).toBe('debt');
    expect(kindOf(account(1, -100, 'deposit'))).toBe('deposit'); // an overdrawn checking account is still checking
  });
});

describe('planForecast — saved rules are counted once', () => {
  const rentHistory = [95, 65, 35, 5].map((d) => tx(1, d, -150_000, 'Acme Property Mgmt', 'Housing'));
  const checking = { ...base, accounts: [account(1, 500_000)], transactions: rentHistory, accountIds: new Set([1]) };

  test('REGRESSION: saving a proposal does not also count its payments as everyday spending', () => {
    const before = planForecast(checking);
    expect(before.irregular.spendCentsPerMonth).toBe(0);
    const saved: RecurringRule = { ...before.detected[0]!.rule, id: 11 };
    const after = planForecast({ ...checking, rules: [saved] });
    expect(after.detected).toEqual([]);
    expect(after.irregular.spendCentsPerMonth).toBe(0);
    expect(after.irregular.spendByCategory).toEqual([]);
    expect(after.forecast.months.map((m) => m.expenseCents)).toEqual(before.forecast.months.map((m) => m.expenseCents));
  });

  test('REGRESSION: a saved card payment is not counted again as money moved out', () => {
    const payments = [95, 65, 35, 5].map((d) => tx(1, d, -150_000, 'Card Payment Northwind', 'Credit Card Payments'));
    const plan = planForecast({ ...checking, transactions: payments });
    const saved: RecurringRule = { ...plan.detected[0]!.rule, id: 12 };
    const after = planForecast({ ...checking, transactions: payments, rules: [saved] });
    expect(after.irregular.internalNetCentsPerMonth).toBe(0);
    expect(after.forecast.months.at(-1)!.endBalanceCents).toBe(plan.forecast.months.at(-1)!.endBalanceCents);
  });

  test('REGRESSION: a rule typed by hand under another name stands for the bank payee', () => {
    // The bank history lands around the 20th (Jun 20, Jul 20, Aug 19, Sep 18); the rule was typed today.
    const rent: RecurringRule = { id: 13, accountId: 1, description: 'Rent', amountCents: -150_000, frequency: { kind: 'monthlyDay', day: 20 }, startDate: TODAY, createdAt: '' };
    const plan = planForecast({ ...checking, rules: [rent] });
    expect(plan.detected).toEqual([]); // not proposed a second time
    const firstMonth = plan.forecast.months.find((m) => m.recurringExpenseCents > 0)!;
    expect(firstMonth.recurringExpenseCents).toBe(150_000); // once, not twice
  });
});

describe('planForecast — a saved proposal is never projected twice', () => {
  const saveFirstProposal = (input: Parameters<typeof planForecast>[0]) => {
    const proposal = planForecast(input).detected[0]!;
    return { ...proposal.rule, id: 21 };
  };

  test('REGRESSION: a yearly bill last paid long ago', () => {
    const renewals = [565, 200].map((d) => tx(1, d, -60_000, 'Acme Car Insurance', 'Insurance'));
    const input = { ...base, accounts: [account(1, 500_000)], transactions: renewals, accountIds: new Set([1]), months: 12 };
    const saved = saveFirstProposal(input);
    expect(saved.frequency).toMatchObject({ kind: 'everyNMonths', months: 12 });
    const plan = planForecast({ ...input, rules: [saved] });
    expect(plan.detected).toEqual([]);
    expect(plan.forecast.occurrences.filter((o) => o.description === 'Acme Car Insurance')).toHaveLength(1);
  });

  test('REGRESSION: a payee whose name has no word of three letters', () => {
    const bills = [95, 65, 35, 5].map((d) => tx(1, d, -9_000, 'AT&T', 'Phone & Internet'));
    const input = { ...base, accounts: [account(1, 500_000)], transactions: bills, accountIds: new Set([1]) };
    const saved = saveFirstProposal(input);
    // Saved with a different amount than it now runs at, so dates alone would not line up enough.
    const plan = planForecast({ ...input, rules: [{ ...saved, amountCents: -12_000 }] });
    expect(plan.detected).toEqual([]);
  });
});

describe('planForecast — what has stopped is not predicted', () => {
  test('REGRESSION: income that stopped months ago is neither proposed nor projected', () => {
    const roommate = [200, 170, 140, 110].map((d) => tx(1, d, 60_000, 'Pat Venmo', 'Person-to-Person'));
    const plan = planForecast({ ...base, accounts: [account(1, 100_000)], transactions: roommate, accountIds: new Set([1]) });
    expect(plan.detected).toEqual([]);
    expect(plan.forecast.months.every((m) => m.recurringIncomeCents === 0)).toBe(true);
  });

  test('a bill one cycle late is still expected (and flagged), not dropped', () => {
    const phone = [100, 70, 40].map((d) => tx(1, d, -8_000, 'Phone Co', 'Phone & Internet'));
    const plan = planForecast({ ...base, accounts: [account(1, 100_000)], transactions: phone, accountIds: new Set([1]) });
    expect(plan.detected.map((d) => d.description)).toEqual(['Phone Co']);
    expect(plan.overdue.map((o) => o.description)).toEqual(['Phone Co']);
  });
});

describe('analyzeHistory + projectPlan', () => {
  test('a caller that only wants balances can skip the overdue scan', () => {
    const phone = [100, 70, 40].map((d) => tx(1, d, -8_000, 'Phone Co', 'Phone & Internet'));
    const analysis = analyzeHistory({ ...base, accounts: [account(1, 100_000)], transactions: phone });
    expect(projectPlan(analysis, { months: 2 }).overdue).toHaveLength(1);
    const balancesOnly = projectPlan(analysis, { months: 2, withOverdue: false });
    expect(balancesOnly.overdue).toEqual([]);
    expect(balancesOnly.forecast).toEqual(projectPlan(analysis, { months: 2 }).forecast);
  });

  test('one analysis serves any view: the same answer as planForecast', () => {
    const analysis = analyzeHistory(base);
    expect(projectPlan(analysis, { months: 3, accountIds: new Set([1]) })).toEqual(planForecast({ ...base, accountIds: new Set([1]) }));
    expect(projectPlan(analysis, { months: 3 })).toEqual(planForecast(base));
  });

  describe('a payee the user cancelled (Subscriptions › I cancelled it)', () => {
    const streamyKey = planForecast(base).detected.find((item) => item.description === 'Streamy')!.key;
    const streamyRule = (): RecurringRule => ({ ...planForecast(base).detected.find((item) => item.description === 'Streamy')!.rule, id: 9, createdAt: '' });
    const card = new Set([2]);
    const bills = (plan: ReturnType<typeof planForecast>) => plan.forecast.months.reduce((sum, month) => sum + month.recurringExpenseCents, 0);

    test('a saved rule for it is no longer projected, on any month', () => {
      const saved = { ...base, rules: [streamyRule()], accountIds: card };
      expect(bills(planForecast(saved))).toBeGreaterThan(0);
      const cancelled = planForecast({ ...saved, cancelled: new Map([[streamyKey, addDaysISO(TODAY, -2)]]) });
      expect(bills(cancelled)).toBe(0);
      // Its past charges are not turned into an everyday average instead: they will not come back.
      expect(cancelled.irregular.spendCentsPerMonth).toBe(0);
      expect(cancelled.overdue).toEqual([]);
    });

    test('a proposal for it is no longer projected', () => {
      const plan = planForecast({ ...base, accountIds: card, cancelled: new Map([[streamyKey, TODAY]]) });
      expect(bills(plan)).toBe(0);
      expect(plan.irregular.spendCentsPerMonth).toBe(0);
    });

    test('charged again after cancelling, it is still running and still projected', () => {
      // Cancelled 20 days ago, charged 5 days ago: the cancellation did not take.
      const plan = planForecast({ ...base, rules: [streamyRule()], accountIds: card, cancelled: new Map([[streamyKey, addDaysISO(TODAY, -20)]]) });
      expect(bills(plan)).toBeGreaterThan(0);
    });

    test('a charge posted within a few days of cancelling was made before it', () => {
      // Cancelled 6 days ago; the charge 5 days ago posted late — still cancelled.
      const plan = planForecast({ ...base, rules: [streamyRule()], accountIds: card, cancelled: new Map([[streamyKey, addDaysISO(TODAY, -6)]]) });
      expect(bills(plan)).toBe(0);
    });

    test('other payees are untouched', () => {
      const plan = planForecast({ ...base, accountIds: new Set([1]), cancelled: new Map([[streamyKey, TODAY]]) });
      expect(plan.forecast.months.some((month) => month.recurringIncomeCents > 0)).toBe(true);
    });
  });
});
