import { describe, expect, test } from 'vitest';
import type { Account, EnrichedTransaction, PayoffDebt } from '../../types';
import { addDaysISO } from '../dateUtils';
import { creditFloats, debtsFrom, defaultBudgetCents, planPayoff, unconnectedLenders } from '../payoff';

const TODAY = '2026-09-24';
const debt = (overrides: Partial<PayoffDebt>): PayoffDebt => ({
  accountId: 1, name: 'Card', owedCents: 100_000, aprBps: 2_400, aprSource: 'set', minimumCents: 5_000, minimumSource: 'set', recentMonthlyPaymentCents: 0,
  ...overrides,
});
const account = (id: number, name: string, balance: number, extra: Partial<Account> = {}): Account => ({
  id, name, kind: balance < 0 ? 'debt' : 'deposit', startingBalanceCents: balance, startingBalanceDate: TODAY, createdAt: '', ...extra,
});
let id = 1;
const tx = (accountId: number, date: string, amountCents: number, description: string, extra: Partial<EnrichedTransaction> = {}): EnrichedTransaction => ({
  id: id++, accountId, date, description, amountCents, source: 'simplefin', createdAt: '', ...extra,
});

describe('planPayoff', () => {
  test('a single debt at 0%: the budget divides it exactly', () => {
    const result = planPayoff([debt({ owedCents: 120_000, aprBps: 0, minimumCents: 10_000 })], 30_000, 'avalanche', TODAY);
    expect(result).toMatchObject({ feasible: true, finishes: true, months: 4, totalInterestCents: 0, debtFreeMonth: '2027-01' });
  });

  test('interest is charged monthly on what is owed', () => {
    // $1,000 at 12% (1%/mo), paying $500: 1000→1010→510, 510→515.10→15.10, 15.10→15.25→0.
    const result = planPayoff([debt({ owedCents: 100_000, aprBps: 1_200, minimumCents: 50_000 })], 50_000, 'avalanche', TODAY);
    expect(result).toMatchObject({ months: 3, totalInterestCents: 1_000 + 510 + 15 });
  });

  test('avalanche puts the extra on the highest rate; snowball on the smallest balance', () => {
    const debts = [
      debt({ accountId: 1, name: 'Northwind Card', owedCents: 1_200_000, aprBps: 2_900, minimumCents: 40_000 }),
      debt({ accountId: 2, name: 'Fabrikam Visa', owedCents: 900_000, aprBps: 800, minimumCents: 20_000 }),
      debt({ accountId: 3, name: 'Contoso Auto Loan', owedCents: 1_500_000, aprBps: 500, minimumCents: 52_500 }),
    ];
    const avalanche = planPayoff(debts, 250_000, 'avalanche', TODAY);
    const snowball = planPayoff(debts, 250_000, 'snowball', TODAY);
    expect(avalanche.perDebt.map((d) => d.name)).toEqual(['Northwind Card', 'Fabrikam Visa', 'Contoso Auto Loan']);
    expect(snowball.perDebt.map((d) => d.name)).toEqual(['Fabrikam Visa', 'Northwind Card', 'Contoso Auto Loan']);
    // Highest-rate-first is never more expensive.
    expect(avalanche.totalInterestCents).toBeLessThanOrEqual(snowball.totalInterestCents);
    const clear = (r: typeof avalanche, name: string) => r.perDebt.find((d) => d.name === name)!.paidOffMonth!;
    expect(clear(avalanche, 'Northwind Card') < clear(avalanche, 'Contoso Auto Loan')).toBe(true);
  });

  test('more money each month finishes sooner and costs less', () => {
    const debts = [debt({ owedCents: 1_200_000, aprBps: 2_900, minimumCents: 40_000 })];
    const base = planPayoff(debts, 80_000, 'avalanche', TODAY);
    const more = planPayoff(debts, 120_000, 'avalanche', TODAY);
    expect(more.months).toBeLessThan(base.months);
    expect(more.totalInterestCents).toBeLessThan(base.totalInterestCents);
  });

  test('a budget below the minimums is refused, with the shortfall', () => {
    const result = planPayoff([debt({ minimumCents: 50_000 }), debt({ accountId: 2, minimumCents: 30_000 })], 60_000, 'avalanche', TODAY);
    expect(result).toMatchObject({ feasible: false, shortfallCents: 20_000, finishes: false });
  });

  test('when interest outruns the payments it says it never finishes, rather than looping forever', () => {
    // $100k at 30% accrues $2,500 a month; $2,000 never catches up.
    const result = planPayoff([debt({ owedCents: 10_000_000, aprBps: 3_000, minimumCents: 200_000 })], 200_000, 'avalanche', TODAY);
    expect(result).toMatchObject({ feasible: true, finishes: false });
    expect(result.debtFreeMonth).toBeUndefined();
  });

  test('REGRESSION: a plan that never finishes reports a sane amount of interest, not fifty years of compounding', () => {
    const result = planPayoff([debt({ owedCents: 10_000_000, aprBps: 3_000, minimumCents: 200_000 })], 200_000, 'avalanche', TODAY);
    // About $2,500 a month: the first year's interest is what the page shows.
    expect(result.firstYearInterestCents).toBeGreaterThan(2_900_000);
    expect(result.firstYearInterestCents).toBeLessThan(3_300_000);
    expect(result.totalInterestCents).toBeLessThan(10_000_000);
    expect(result.perDebt[0]!.interestCents).toBeLessThan(10_000_000);
  });

  test('a finishing plan reports its first year of interest too', () => {
    const result = planPayoff([debt({ owedCents: 100_000, aprBps: 1_200, minimumCents: 50_000 })], 50_000, 'avalanche', TODAY);
    expect(result.firstYearInterestCents).toBe(result.totalInterestCents);
  });

  test('no debts is trivially done', () => {
    expect(planPayoff([], 0, 'avalanche', TODAY)).toMatchObject({ feasible: true, finishes: true, months: 0 });
  });
});

describe('defaultBudgetCents', () => {
  test('the pace already being paid, never below the minimums, rounded up to $50', () => {
    expect(defaultBudgetCents([debt({ minimumCents: 5_000, recentMonthlyPaymentCents: 61_234 })])).toBe(65_000);
    expect(defaultBudgetCents([debt({ minimumCents: 70_000, recentMonthlyPaymentCents: 10_000 })])).toBe(70_000);
    expect(defaultBudgetCents([])).toBe(0);
  });
});

describe('debtsFrom — terms from history', () => {
  test('estimates a card rate from the interest actually charged, and uses the card minimum formula', () => {
    const card = account(2, 'Northwind Card', -1_200_000);
    const rows = [
      tx(2, '2026-08-14', -30_500, 'Interest Charge on Purchases'),
      tx(2, '2026-09-14', -29_800, 'Interest Charge on Purchases'),
      tx(2, '2026-09-13', -4_390, 'TICKET SELLER ONLINE'),
      tx(2, '2026-09-15', 100_000, 'MOBILE PAYMENT - THANK YOU'),
    ];
    const [d] = debtsFrom([card], rows, TODAY);
    expect(d).toMatchObject({ owedCents: 1_200_000, aprSource: 'estimated', minimumSource: 'estimated' });
    expect(d!.aprBps).toBeGreaterThan(2_800);
    expect(d!.aprBps).toBeLessThan(3_300);
    // 1% of the balance plus a month's interest.
    expect(d!.minimumCents).toBeGreaterThan(40_000);
  });

  test('REGRESSION: after a big paydown, the rate is read against what was owed when interest was charged', () => {
    // ~30% on ~$12k, then $11k paid off last week: interest over TODAY's $1k balance would read as 350%.
    const card = account(2, 'Northwind Card', -100_000);
    const rows = [
      tx(2, '2026-08-14', -30_000, 'Interest Charge on Purchases'),
      tx(2, '2026-09-14', -29_000, 'Interest Charge on Purchases'),
      tx(2, '2026-09-18', 1_100_000, 'PAYMENT - THANK YOU'),
    ];
    const [d] = debtsFrom([card], rows, TODAY);
    expect(d!.aprBps).toBeGreaterThan(2_800);
    expect(d!.aprBps).toBeLessThan(3_300);
  });

  test('an estimated rate never goes past what cards charge', () => {
    const card = account(2, 'Northwind Card', -10_000);
    const [d] = debtsFrom([card], [tx(2, '2026-09-14', -9_000, 'INTEREST CHARGE')], TODAY);
    expect(d!.aprBps).toBeLessThanOrEqual(6_000);
  });

  test("a loan's minimum is its steady monthly payment, even when a month was split in two", () => {
    const loan = account(3, 'Contoso Auto Loan', -1_500_000);
    const rows = [
      tx(3, '2026-07-06', 52_500, 'PAYMENT FROM SHARE'),
      tx(3, '2026-08-06', 10_000, 'PAYMENT FROM SHARE PARTIAL'),
      tx(3, '2026-08-07', 42_500, 'PAYMENT FROM SHARE PARTIAL'),
      tx(3, '2026-09-06', 52_500, 'PAYMENT FROM SHARE'),
    ];
    expect(debtsFrom([loan], rows, TODAY)[0]).toMatchObject({ minimumCents: 52_500, aprSource: 'unknown', aprBps: 0 });
  });

  /** A payment due on the 1st, posted the Friday before when the 1st is a weekend. */
  const businessDay = (iso: string) => {
    const weekday = new Date(`${iso}T12:00:00Z`).getUTCDay();
    return weekday === 6 ? addDaysISO(iso, -1) : weekday === 0 ? addDaysISO(iso, -2) : iso;
  };

  test('REGRESSION: a loan payment posted early across a month boundary is still one payment a month (every day of the year)', () => {
    const loan = account(3, 'Contoso Auto Loan', -1_500_000);
    const payments = Array.from({ length: 30 }, (_, i) => {
      const due = new Date(Date.UTC(2025, 9 + i, 1)).toISOString().slice(0, 10);
      return tx(3, businessDay(due), 52_500, 'PAYMENT FROM SHARE');
    });
    const wrong = Array.from({ length: 365 }, (_, i) => addDaysISO('2026-01-01', i)).filter((today) => {
      const rows = payments.filter((row) => row.date <= today);
      return debtsFrom([{ ...loan, startingBalanceDate: today }], rows, today)[0]?.minimumCents !== 52_500;
    });
    expect(wrong).toEqual([]);
  });

  test('REGRESSION: the recent pace is averaged over the history the account actually has', () => {
    // Connected 46 days ago, with $1,750 paid since: that is ~$1,117/month, not $583 (which dividing by 90 days gave).
    const card = account(2, 'Northwind Card', -1_200_000);
    const rows = [tx(2, '2026-08-09', -4_000, 'LATE FEE'), tx(2, '2026-08-14', 75_000, 'PAYMENT'), tx(2, '2026-09-15', 100_000, 'PAYMENT')];
    expect(debtsFrom([card], rows, TODAY)[0]!.recentMonthlyPaymentCents).toBe(Math.round((175_000 * 30) / 47));
  });

  test('what the user sets always wins over an estimate', () => {
    const loan = account(3, 'Contoso Auto Loan', -1_500_000, { aprBps: 549, minimumPaymentCents: 60_000 });
    expect(debtsFrom([loan], [], TODAY)[0]).toMatchObject({ aprBps: 549, aprSource: 'set', minimumCents: 60_000, minimumSource: 'set' });
  });

  test('a debt that owes nothing today is left out of the plan', () => {
    expect(debtsFrom([account(4, 'Credit line', 0, { kind: 'debt' })], [], TODAY)).toEqual([]);
  });

  test("today's balance moves the starting balance forward, and never counts a future row", () => {
    const card = account(5, 'Card', -100_000, { startingBalanceDate: '2026-09-01' });
    const rows = [tx(5, '2026-09-10', -20_000, 'PURCHASE'), tx(5, '2026-12-01', -99_999, 'FUTURE')];
    expect(debtsFrom([card], rows, TODAY)[0]!.owedCents).toBe(120_000);
  });
});

describe('unconnectedLenders and creditFloats', () => {
  test('lenders paid from checking with no connected account are listed; connected ones are not', () => {
    const accounts = [account(1, 'Checking', 300_000), account(2, 'Northwind Rewards Card', -1_200_000)];
    const pay = (merchant: string, cents: number, date = '2026-09-10') => tx(1, date, -cents, merchant.toUpperCase(), { merchant, effectiveCategory: 'Credit Card Payments' });
    const lenders = unconnectedLenders(accounts, [pay('Tailspin Bank', 100_000), pay('Tailspin Bank', 150_000, '2026-08-10'), pay('Northwind', 75_000), pay('Wingtip Card', 30_000)], TODAY);
    expect(lenders).toEqual([
      { merchant: 'Tailspin Bank', totalCents: 250_000, count: 2, lastDate: '2026-09-10' },
      { merchant: 'Wingtip Card', totalCents: 30_000, count: 1, lastDate: '2026-09-10' },
    ]);
  });

  test('REGRESSION: a lender shows up before the AI has named it, by its bank text', () => {
    const accounts = [account(1, 'Checking', 300_000)];
    const payment = tx(1, '2026-09-10', -40_000, 'WITHDRAWAL ACH TAILSPIN BANK TYPE: PAYMENT', { effectiveCategory: 'Credit Card Payments' });
    const lenders = unconnectedLenders(accounts, [payment], TODAY);
    expect(lenders).toHaveLength(1);
    expect(lenders[0]!.merchant.toLowerCase()).toContain('tailspin');
  });

  test('REGRESSION: a store card paid under its issuer\'s name is connected when its payments show up on the card', () => {
    // The checking side says "Tailspin Pay"; the card is "Wingtip Store Card"; the card credits the payment
    // three days before the bank debits it. Same money, so the lender is connected.
    const accounts = [account(1, 'Checking', 300_000), account(7, 'Wingtip Store Card – Credit Card', -47_741)];
    const payment = tx(1, '2026-07-14', -48_639, 'WITHDRAWAL ACH TAILSPIN PAY II TYPE: WEB PYMT', { effectiveCategory: 'Credit Card Payments' });
    const credited = tx(7, '2026-07-11', 48_639, 'PAYMENT - THANK YOU');
    expect(unconnectedLenders(accounts, [payment, credited], TODAY)).toEqual([]);
  });

  test('a same-size credit only connects a lender when it lands on a card, within a week', () => {
    const accounts = [account(1, 'Checking', 300_000), account(2, 'Savings', 500_000), account(7, 'Wingtip Store Card', -47_741)];
    const payment = tx(1, '2026-07-14', -48_639, 'TAILSPIN PAY', { effectiveCategory: 'Credit Card Payments' });
    // A deposit account is not a card being paid; and three weeks apart is not the same payment.
    const intoSavings = tx(2, '2026-07-14', 48_639, 'TRANSFER IN');
    const weeksLater = tx(7, '2026-08-04', 48_639, 'PAYMENT - THANK YOU');
    expect(unconnectedLenders(accounts, [payment, intoSavings, weeksLater], TODAY).map((lender) => lender.totalCents)).toEqual([48_639]);
  });

  test('a credit line at zero that is drawn and repaid every month is surfaced', () => {
    const line = account(6, 'Quick Line of Credit', 0, { kind: 'debt' });
    const rows = [
      tx(6, '2026-08-03', -100_000, 'LOAN ADVANCE'), tx(6, '2026-08-10', -150_000, 'LOAN ADVANCE'), tx(6, '2026-08-12', -50_000, 'LOAN ADVANCE'),
      tx(6, '2026-08-14', 300_247, 'PAYMENTS FROM SHARE'),
    ];
    expect(creditFloats([line], rows, TODAY)).toEqual([{ accountId: 6, name: 'Quick Line of Credit', borrowedCents: 300_000, draws: 3 }]);
  });
});
