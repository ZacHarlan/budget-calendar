import { describe, expect, test } from 'vitest';
import type { Budget, EnrichedTransaction } from '../../types';
import { budgetEmailReasons, budgetHistory, budgetMonth, matchesBudget, renderBudgetEmail } from '../budgets';
import { nameTransactions } from '../merchantTotals';

let nextId = 1;
const tx = (date: string, cents: number, merchant: string, category = 'Dining & Takeout'): EnrichedTransaction => ({
  id: nextId++, accountId: 1, date, description: merchant.toUpperCase(), amountCents: cents, source: 'simplefin', createdAt: '', merchant, effectiveCategory: category,
});
const lunches: Budget = {
  id: 'lunches', name: 'Weekday lunches', monthlyLimitCents: 12_000,
  rule: { categories: ['Dining & Takeout'], weekdaysOnly: true, maxPerPurchaseCents: 2_500 },
};
const named = (row: EnrichedTransaction) => nameTransactions([row])[0]!;

// October 2026: the 1st is a Thursday; the 3rd–4th and 10th–11th are weekends.
describe('matchesBudget — what counts', () => {
  test('the category, on a weekday, no bigger than the most one purchase can be', () => {
    expect(matchesBudget(lunches.rule, named(tx('2026-10-05', -1_500, 'Corner Deli')))).toBe(true);
    expect(matchesBudget(lunches.rule, named(tx('2026-10-04', -1_500, 'Corner Deli')))).toBe(false); // Sunday
    expect(matchesBudget(lunches.rule, named(tx('2026-10-05', -4_200, 'Corner Deli')))).toBe(false); // a family dinner
    expect(matchesBudget(lunches.rule, named(tx('2026-10-05', -1_500, 'Corner Grocer', 'Groceries')))).toBe(false);
    expect(matchesBudget(lunches.rule, named(tx('2026-10-05', 900, 'Corner Deli')))).toBe(true); // a refund lowers the spend
  });

  test('stores narrow it by whole words; moves between accounts never count', () => {
    const rule = { categories: [], stores: ['Bagel Barn'] };
    expect(matchesBudget(rule, named(tx('2026-10-05', -800, 'Bagel Barn #12', 'Coffee')))).toBe(true);
    expect(matchesBudget(rule, named(tx('2026-10-05', -800, 'Bagel Barnyard', 'Coffee')))).toBe(false);
    expect(matchesBudget({ categories: ['Transfers'] }, named(tx('2026-10-05', -800, 'Transfer to savings', 'Transfers')))).toBe(false);
  });
});

describe('budgetMonth — how the month is going', () => {
  const rows = [
    tx('2026-09-30', -1_000, 'Corner Deli'), // last month
    tx('2026-10-01', -1_500, 'Corner Deli'),
    tx('2026-10-02', -1_250, 'Bagel Barn'),
    tx('2026-10-03', -2_000, 'Corner Deli'), // Saturday
    tx('2026-10-05', -1_000, 'Corner Deli'),
    tx('2026-10-06', 250, 'Corner Deli'), // refund
    tx('2026-10-07', -1_800, 'Bagel Barn'),
    tx('2026-10-08', -5_000, 'Corner Deli'), // too big to be a lunch
  ];

  test('what was spent, every purchase that counted, and the weekdays left', () => {
    const month = budgetMonth(lunches, rows, '2026-10', '2026-10-08');
    expect(month).toMatchObject({ month: '2026-10', spentCents: 5_300, limitCents: 12_000, daysLeft: 16 });
    expect(month.purchases.map((purchase) => [purchase.date, purchase.amountCents])).toEqual([
      ['2026-10-01', -1_500],
      ['2026-10-02', -1_250],
      ['2026-10-05', -1_000],
      ['2026-10-06', 250],
      ['2026-10-07', -1_800],
    ]);
    // Six weekdays have passed (1, 2, 5, 6, 7, 8): 5,300 over 6 of the month's 22 weekdays.
    expect(month.projectedCents).toBe(19_433);
  });

  test('no pace until enough days have passed; a past month has no days left', () => {
    expect(budgetMonth(lunches, rows, '2026-10', '2026-10-02').projectedCents).toBeUndefined();
    expect(budgetMonth(lunches, rows, '2026-09', '2026-10-08')).toMatchObject({ spentCents: 1_000, daysLeft: 0 });
    expect(budgetMonth(lunches, rows, '2026-10', '2026-10-31')).toMatchObject({ daysLeft: 0, projectedCents: 5_300 });
  });

  test('the history is the last six months, oldest first, ending with this one', () => {
    expect(budgetHistory(lunches, rows, '2026-10-08').map((month) => month.month)).toEqual(['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10']);
  });
});

describe('the budget email', () => {
  const month = (spentCents: number) => ({ month: '2026-10', spentCents, limitCents: 12_000, purchases: [], daysLeft: 10 });

  test('Mondays, once past 80%, and once over — each its own reason', () => {
    expect(budgetEmailReasons(month(5_000), '2026-10-12')).toEqual(['week|2026-W42']);
    expect(budgetEmailReasons(month(9_600), '2026-10-13')).toEqual(['near|2026-10']);
    expect(budgetEmailReasons(month(12_100), '2026-10-14')).toEqual(['over|2026-10']);
    expect(budgetEmailReasons(month(5_000), '2026-10-14')).toEqual([]);
  });

  test('every item is a bullet, each purchase listed, and text from the bank is escaped', () => {
    const rows = [tx('2026-10-05', -1_000, 'Deli <b>&</b> Co'), tx('2026-10-07', -1_800, 'Bagel Barn')];
    const [previous, current] = budgetHistory(lunches, rows, '2026-10-08', 2);
    const email = renderBudgetEmail(lunches, current!, previous, 'http://localhost:5173');
    expect(email.subject).toBe('Weekday lunches: $28.00 of $120.00 spent in October');
    expect(email.text).toContain('• Spent $28.00 of $120.00 (23%)\n  $92.00 left for the 16 weekdays remaining.');
    expect(email.text).toContain('• 2 purchases this month\n  – Mon, Oct 5: Deli <b>&</b> Co $10.00\n  – Wed, Oct 7: Bagel Barn $18.00');
    expect(email.text).toContain('• Last month: $0.00 of $120.00');
    expect(email.html).toContain('<li>Mon, Oct 5: Deli &lt;b&gt;&amp;&lt;/b&gt; Co $10.00</li>');
    expect(email.html).not.toContain('<b>&</b>');
    // Spent, the pace (six weekdays in), the purchases, last month.
    expect(email.html.match(/<li /g)).toHaveLength(4);
    expect(email.text).toContain('• At this pace: about $102.67 by the end of October');
  });

  test('over the limit says so in the subject', () => {
    const rows = [tx('2026-10-05', -2_400, 'Corner Deli'), ...['06', '07', '08', '09', '12'].map((day) => tx(`2026-10-${day}`, -2_000, 'Corner Deli'))];
    const [previous, current] = budgetHistory(lunches, rows, '2026-10-12', 2);
    const email = renderBudgetEmail(lunches, current!, previous, 'http://localhost:5173');
    expect(email.subject).toBe('Weekday lunches: over budget by $4.00 in October');
    expect(email.text).toContain('Over by $4.00.');
    expect(email.text).not.toContain('At this pace');
  });
});
