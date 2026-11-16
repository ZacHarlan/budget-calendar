import { describe, expect, test } from 'vitest';
import { calculate } from '../../server/ai/chat/calculator';
import { accountLabels, maskNumbers, merchantLabel } from '../../server/ai/chat/privacy';
import { type ChatData, createToolbox, lookupLabel } from '../../server/ai/chat/tools';
import { addDaysISO } from '../../src/services/dateUtils';
import { formatCents } from '../../src/services/money';
import { debtsFrom, defaultBudgetCents, planPayoff } from '../../src/services/payoff';
import { occasionRule } from '../../src/services/occasions';
import { analyzeHistory, projectPlan } from '../../src/services/planForecast';
import type { Account, EnrichedTransaction } from '../../src/types';

// A fixed day: every figure below is deterministic whatever the real date.
const TODAY = '2026-09-15';

const checking: Account = { id: 1, name: 'Northwind Bank – CHECKING (1234)', kind: 'deposit', startingBalanceCents: 250_000, startingBalanceDate: TODAY, createdAt: '' };
const savings: Account = { id: 2, name: 'Northwind Bank – SAVINGS (5678)', kind: 'deposit', startingBalanceCents: 800_000, startingBalanceDate: TODAY, createdAt: '' };
const card: Account = { id: 3, name: 'Acme Card Mastercard®-9876 (9876)', kind: 'debt', aprBps: 2499, startingBalanceCents: -120_000, startingBalanceDate: TODAY, createdAt: '' };

let nextId = 1;
const tx = (accountId: number, date: string, description: string, amountCents: number, extra: Partial<EnrichedTransaction> = {}): EnrichedTransaction => ({
  id: nextId++,
  accountId,
  date,
  description,
  amountCents,
  source: 'simplefin',
  createdAt: '',
  ...extra,
});

const groceries = (date: string, cents: number) => tx(1, date, 'COSTCO WHSE #1234 SPRINGFIELD', -cents, { merchant: 'Costco', effectiveCategory: 'Groceries', categoryFromAi: true });
const transactions: EnrichedTransaction[] = [
  groceries('2026-06-03', 12_345),
  groceries('2026-07-02', 9_870),
  groceries('2026-08-04', 15_001),
  groceries('2026-08-20', 4_444),
  groceries('2026-09-01', 11_110),
  // Pay every 14 days, and a card bill paid from checking.
  ...Array.from({ length: 8 }, (_, i) => tx(1, addDaysISO('2026-05-29', i * 14), 'ACH DEPOSIT ACME CORP PAYROLL NAME: JANE DOE', 210_000, { effectiveCategory: 'Income' })),
  ...['2026-06-10', '2026-07-10', '2026-08-10', '2026-09-10'].map((date) => tx(3, date, 'STREAMY.COM 866-555-0100', -1_599, { merchant: 'Streamy', effectiveCategory: 'Subscriptions & Streaming' })),
  ...['2026-06-12', '2026-07-12', '2026-08-12', '2026-09-12'].map((date) => tx(1, date, 'ACME CARD AUTOPAY 000111222', -30_000, { effectiveCategory: 'Credit Card Payments' })),
];

const data = (extra: Partial<ChatData> = {}): ChatData => ({
  today: TODAY,
  accounts: [checking, savings, card],
  transactions,
  rules: [],
  exceptions: [],
  settings: { lowBalanceThresholdCents: 50_000 },
  receipts: [],
  ...extra,
});

const run = (name: string, input: unknown, chat = data()) => createToolbox(chat).run(name, input);
const ok = (name: string, input: unknown, chat?: ChatData) => {
  const outcome = run(name, input, chat);
  expect(outcome.isError, JSON.stringify(outcome.result)).toBe(false);
  return outcome.result as Record<string, any>;
};

describe('find_transactions', () => {
  test('totals cover every match, even when only a few rows are shown', () => {
    const result = ok('find_transactions', { text: 'costco', limit: 2 });
    expect(result.matched).toBe(5);
    expect(result.money_out).toBe(formatCents(12_345 + 9_870 + 15_001 + 4_444 + 11_110));
    expect(result.transactions).toHaveLength(2);
    expect(result.note).toBe('Showing 2 of 5; the totals above cover all 5.');
    expect(result.transactions[0]).toEqual({ date: '2026-09-01', merchant: 'Costco', category: 'Groceries', amount: '-$111.10', account: 'Northwind Bank – CHECKING' });
    expect(result.by_month.find((month: { month: string }) => month.month === '2026-08')).toEqual({ month: '2026-08', money_out: '$194.45', money_in: '$0.00', count: 2 });
  });

  test('dates, sizes, direction and category narrow it; largest-first ordering', () => {
    expect(ok('find_transactions', { text: 'costco', start: '2026-08-01', end: '2026-08-31' }).matched).toBe(2);
    expect(ok('find_transactions', { category: 'groceries', min_amount: 100 }).matched).toBe(3); // 123.45, 150.01, 111.10
    expect(ok('find_transactions', { direction: 'income' }).matched).toBe(8);
    expect(ok('find_transactions', { text: 'costco', sort: 'largest', limit: 1 }).transactions[0].amount).toBe('-$150.01');
  });

  test('accounts are named, not numbered; an unknown or ambiguous one is explained', () => {
    expect(ok('find_transactions', { account: 'acme card' }).matched).toBe(4);
    const unknown = run('find_transactions', { account: 'Chase' });
    expect(unknown.isError).toBe(true);
    expect(JSON.stringify(unknown.result)).toContain('Accounts: Northwind Bank – CHECKING; Northwind Bank – SAVINGS; Acme Card Mastercard®');
    expect(JSON.stringify(run('find_transactions', { account: 'northwind' }).result)).toContain('matches several accounts');
  });

  test('bad input comes back as an error the model can fix', () => {
    expect(run('find_transactions', { start: 'last week' })).toMatchObject({ isError: true, result: { error: expect.stringContaining('start: use YYYY-MM-DD') } });
    expect(run('find_transactions', { category: 'Yachts' })).toMatchObject({ isError: true, result: { error: expect.stringContaining('Categories in use:') } });
    expect(run('no_such_tool', {})).toMatchObject({ isError: true });
  });
});

describe('the other lookups say what the app pages say', () => {
  test('spending_summary: the Reports numbers, in dollars', () => {
    const result = ok('spending_summary', { start: '2026-08-01', end: '2026-08-31' });
    expect(result.income).toBe(formatCents(2 * 210_000));
    expect(result.byCategory.find((row: { category: string }) => row.category === 'Groceries').spent).toBe('$194.45');
    // A card payment is a transfer, not spending.
    expect(result.spending).toBe(formatCents(15_001 + 4_444 + 1_599));
  });

  test('forecast: the Forecast page’s months, for the accounts that hold money by default', () => {
    const chat = data();
    const result = ok('forecast', { months: 2 }, chat);
    const expected = projectPlan(analyzeHistory({ ...chat }), { months: 2, accountIds: new Set([1, 2]), ignoredKeys: new Set() });
    expect(result.months.map((month: { end_balance: string }) => month.end_balance)).toEqual(expected.forecast.months.map((month) => formatCents(month.endBalanceCents)));
    expect(result.accounts).toContain('accounts that hold money');
    expect(result.safe_to_spend).toBeDefined();
    expect(ok('forecast', { account: 'all' }, chat).note).toContain('not an overdraft');
  });

  test('debts: the Debt page’s plan, and a what-if with extra money', () => {
    const chat = data();
    const result = ok('debts', { extra_per_month: 200 }, chat);
    const owed = debtsFrom(chat.accounts, chat.transactions, TODAY);
    const plan = planPayoff(owed, defaultBudgetCents(owed), 'avalanche', TODAY);
    expect(result.debts).toEqual([expect.objectContaining({ debt: 'Acme Card Mastercard®', owed: '$1,200.00', apr: '24.99%', apr_source: 'entered by the user' })]);
    expect(result.plan.total_interest).toBe(formatCents(plan.totalInterestCents));
    expect(result.plan.debt_free_month).toBe(plan.debtFreeMonth);
    expect(result.with_extra.months).toBeLessThanOrEqual(result.plan.months);
  });

  test('balance_history: past days only; the future belongs to forecast', () => {
    const result = ok('balance_history', { start: '2026-09-10', end: TODAY });
    expect(result.points.at(-1)).toEqual({ date: TODAY, balance: formatCents(250_000 + 800_000) });
    expect(run('balance_history', { start: TODAY, end: '2026-10-01' })).toMatchObject({ isError: true, result: { error: expect.stringContaining('use forecast') } });
  });

  test('recurring: detected pay and bills, with what comes next', () => {
    const result = ok('recurring', {});
    expect(result.detected_not_saved.map((item: { what: string }) => item.what)).toEqual(expect.arrayContaining([expect.stringMatching(/acme/i)]));
    expect(JSON.stringify(result)).not.toMatch(/JANE DOE|000111222/);
  });

  test('recurring: occasions listed on their own, with their budgets and the monthly set-aside', () => {
    const birthday = { id: 50, ...occasionRule({ name: "Sam's birthday", month: 11, day: 2, budgetCents: 30_000, accountId: 1 }, TODAY), createdAt: '' };
    const result = ok('recurring', {}, data({ rules: [birthday] }));
    expect(result.saved_rules).toEqual([]);
    expect(result.occasions).toEqual({
      per_year: '$300.00',
      set_aside_this_month: '$0.00',
      set_aside_schedule: [{ month: '2026-10', amount: '$300.00', for: ["Sam's birthday"] }],
      note: expect.stringContaining('month before'),
      upcoming: [{ what: "Sam's birthday", date: '2026-11-02', budget: '$300.00', set_aside_in: '2026-10', account: 'Northwind Bank – CHECKING' }],
    });
  });

  test('calculate: exact arithmetic, and nothing but arithmetic', () => {
    expect(ok('calculate', { expression: '$1,200.00 * 24.99% / 12' }).result).toBe(24.99);
    expect(run('calculate', { expression: 'process.exit(1)' })).toMatchObject({ isError: true });
  });

  test('each lookup has a plain-language label for the chat', () => {
    expect(lookupLabel('find_transactions', { text: 'costco', start: '2026-08-01', end: '2026-08-31' })).toBe('Searched transactions for “costco” (2026-08-01 to 2026-08-31)');
    expect(lookupLabel('forecast', { months: 6 })).toBe('Looked 6 months ahead');
    expect(lookupLabel('debts', {})).toBe('Checked debts and the payoff plan');
  });
});

describe('what the chat may show the model', () => {
  test('accounts lose their numbers (years stay) and stay unique', () => {
    const { entries } = accountLabels([
      checking,
      card,
      { ...checking, id: 4, name: 'Northwind Bank – CHECKING (4321)' },
      { ...checking, id: 5, name: 'Credit Union – 2019 HONDA PILOT (0L04)' },
    ]);
    expect(entries.map((entry) => entry.label)).toEqual(['Northwind Bank – CHECKING', 'Acme Card Mastercard®', 'Northwind Bank – CHECKING (2)', 'Credit Union – 2019 HONDA PILOT']);
  });

  test("bank text is masked as for categorizing; the model's own merchant name passes", () => {
    expect(merchantLabel({ description: 'ACH DEPOSIT ACME CORP PAYROLL NAME: JANE DOE' })).toBe('ACH DEPOSIT ACME CORP PAYROLL');
    expect(merchantLabel({ description: 'STREAMY.COM 866-555-0100' })).toBe('STREAMY.COM ##-##-##');
    expect(merchantLabel({ description: 'X', merchant: '7-Eleven' })).toBe('7-Eleven');
    expect(maskNumbers('ACME CARD AUTOPAY 000111222')).toBe('ACME CARD AUTOPAY #########');
  });
});

describe('calculate', () => {
  test('precedence, signs, powers and percentages', () => {
    expect(calculate('1 + 2 * 3')).toBe(7);
    expect(calculate('(1 + 2) * 3')).toBe(9);
    expect(calculate('-2^2')).toBe(-4);
    expect(calculate('2^-1')).toBe(0.5);
    expect(calculate('0.1 + 0.2')).toBe(0.3);
    expect(calculate('50% * 80')).toBe(40);
    expect(calculate('1,234.56 − 34.56')).toBe(1200);
  });

  test('refuses what is not arithmetic', () => {
    for (const bad of ['', '1 / 0', '2 +', 'alert(1)', '(1 + 2', '1e999 * 10']) expect(() => calculate(bad)).toThrow();
  });
});

describe('receipt_items', () => {
  const receipts = [
    { status: 'read' as const, date: '2026-09-02', merchant: 'Fabrikam Market', items: [{ description: 'Whole milk', amountCents: 399, category: 'Groceries' }, { description: 'Paper towels', amountCents: 1_599, category: 'Home & Garden' }] },
    { status: 'read' as const, date: '2026-09-09', merchant: 'Northwind Grocer', items: [{ description: 'Milk 2%', amountCents: 429, category: 'Groceries' }] },
  ];

  test('what receipts say was bought: totals over every matching item, by store and category', () => {
    const result = ok('receipt_items', { text: 'milk' }, data({ receipts }));
    expect(result).toMatchObject({ receipts_searched: 2, matched_items: 2, total: '$8.28' });
    expect(result.by_store).toEqual([
      { store: 'Northwind Grocer', amount: '$4.29', items: 1 },
      { store: 'Fabrikam Market', amount: '$3.99', items: 1 },
    ]);
    expect(result.note).toContain('Only purchases with a saved receipt');
    expect(ok('receipt_items', { category: 'home & garden' }, data({ receipts })).total).toBe('$15.99');
  });

  test('labelled for the chat', () => {
    expect(lookupLabel('receipt_items', { text: 'milk' })).toBe('Checked receipts for “milk”');
  });
});

