import { describe, expect, test } from 'vitest';
import type { EnrichedTransaction } from '../../types';
import { addDaysISO } from '../dateUtils';
import { projectFutureOccurrences } from '../recurrence';
import { detectRecurring, estimateIrregular } from '../recurringDetection';

let nextId = 1;
const tx = (date: string, amountCents: number, merchant: string, category?: string): EnrichedTransaction => ({
  id: nextId++,
  accountId: 1,
  date,
  description: `DEBIT CARD ${merchant.toUpperCase()} 1234 ELMORE KS`,
  amountCents,
  source: 'simplefin',
  createdAt: '2026-01-01T00:00:00.000Z',
  merchant,
  ...(category !== undefined && { effectiveCategory: category }),
});

/** `count` charges starting at `start`, every `stepDays`. */
const series = (start: string, stepDays: number, count: number, amountCents: number, merchant: string, category?: string) =>
  Array.from({ length: count }, (_, i) => tx(addDaysISO(start, i * stepDays), amountCents, merchant, category));

const find = (items: ReturnType<typeof detectRecurring>, name: string) => items.find((item) => item.description === name);

describe('detectRecurring', () => {
  test('finds a biweekly paycheck as income, in phase with the last one', () => {
    const rows = series('2026-07-03', 14, 7, 250_000, 'Acme Corp', 'Income');
    const payroll = find(detectRecurring(rows), 'Acme Corp')!;

    expect(payroll).toMatchObject({
      amountCents: 250_000, // positive: money in
      cadenceLabel: 'every 2 weeks',
      occurrences: 7,
      category: 'Income',
    });
    expect(payroll.rule.frequency).toEqual({ kind: 'weekly', intervalWeeks: 2 });
    // Anchored to the last sighting so the rhythm continues, not restarts.
    expect(payroll.rule.startDate).toBe('2026-09-25');
    expect(payroll.confidence).toBeGreaterThan(0.9);
  });

  test('the detected rule projects the dates you would expect', () => {
    const payroll = find(detectRecurring(series('2026-07-03', 14, 7, 250_000, 'Acme Corp')), 'Acme Corp')!;
    const projected = projectFutureOccurrences([payroll.rule], [], '2026-09-12', '2026-09-13', '2026-10-31');
    expect(projected.map((o) => o.date)).toEqual(['2026-09-25', '2026-10-09', '2026-10-23']);
    expect(projected[0]).toMatchObject({ amountCents: 250_000, description: 'Acme Corp' });
  });

  test('finds a monthly bill on its day of the month', () => {
    const rent = find(detectRecurring(series('2026-06-03', 30, 4, -150_000, 'Acme Home Loans', 'Housing')), 'Acme Home Loans')!;
    expect(rent.rule.frequency).toEqual({ kind: 'monthlyDay', day: 3 });
    expect(rent.cadenceLabel).toBe('monthly on the 3rd');
    expect(rent.amountCents).toBe(-150_000); // negative: money out
  });

  test('tells twice-monthly apart from every-two-weeks by the days it lands on', () => {
    const rows = ['2026-06-01', '2026-06-15', '2026-07-01', '2026-07-15', '2026-08-01', '2026-08-15'].map((date) =>
      tx(date, 180_000, 'Payroll Inc', 'Income'),
    );
    const detected = find(detectRecurring(rows), 'Payroll Inc')!;
    expect(detected.rule.frequency).toEqual({ kind: 'semimonthly', days: [1, 15] });
    expect(detected.cadenceLabel).toBe('twice a month (1st and 15th)');
  });

  test('finds a weekly charge', () => {
    const detected = find(detectRecurring(series('2026-08-01', 7, 6, -1_176, 'Apple')), 'Apple')!;
    expect(detected.rule.frequency).toEqual({ kind: 'weekly', intervalWeeks: 1 });
    expect(detected.cadenceLabel).toBe('every week');
  });

  test.each([
    ['too few sightings', [tx('2026-07-01', -5_000, 'Twice'), tx('2026-08-01', -5_000, 'Twice')]],
    ['no rhythm', ['2026-06-02', '2026-06-19', '2026-08-27', '2026-09-03'].map((d) => tx(d, -5_000, 'Random'))],
    ['amounts all over the place', [tx('2026-07-01', -1_000, 'Varies'), tx('2026-08-01', -9_000, 'Varies'), tx('2026-09-01', -50_000, 'Varies')]],
  ])('does not predict from %s', (_label, rows) => {
    expect(detectRecurring(rows)).toEqual([]);
  });

  test('finds a quarterly bill, in phase with its months', () => {
    const rows = ['2026-01-15', '2026-04-15', '2026-07-15', '2026-10-15'].map((date) => tx(date, -30_000, 'Quarterly Co', 'Insurance'));
    const detected = find(detectRecurring(rows), 'Quarterly Co')!;
    expect(detected.rule.frequency).toEqual({ kind: 'everyNMonths', months: 3, day: 15 });
    expect(detected.cadenceLabel).toBe('quarterly on the 15th');
    const next = projectFutureOccurrences([detected.rule], [], '2026-10-20', '2026-10-21', '2027-06-30').map((o) => o.date);
    expect(detected.rule.startDate).toBe('2026-10-15');
    expect(next).toEqual(['2027-01-15', '2027-04-15']);
  });

  test('an annual renewal qualifies on two sightings, but only as "less certain"', () => {
    const detected = find(detectRecurring(series('2025-03-01', 365, 2, -60_000, 'Car Insurance', 'Insurance')), 'Car Insurance')!;
    expect(detected.rule.frequency).toEqual({ kind: 'everyNMonths', months: 12, day: 1 });
    expect(detected.occurrences).toBe(2);
    expect(detected.confidence).toBeLessThanOrEqual(0.7);
  });

  test('two similar grocery trips three months apart are a coincidence, not a schedule', () => {
    expect(detectRecurring(series('2026-06-01', 91, 2, -12_000, 'Hy-Vee', 'Groceries'))).toEqual([]);
    // …and a short rhythm still needs three sightings, whatever the category.
    expect(detectRecurring(series('2026-06-01', 30, 2, -12_000, 'Some Bill', 'Utilities'))).toEqual([]);
  });

  test('a one-off price change does not break the rhythm, and the typical amount wins', () => {
    const rows = series('2026-05-05', 30, 5, -1_599, 'Netflix', 'Subscriptions & Streaming');
    rows[2] = tx('2026-07-05', -9_999, 'Netflix', 'Subscriptions & Streaming'); // an odd month
    const detected = find(detectRecurring(rows), 'Netflix')!;
    expect(detected.amountCents).toBe(-1_599);
    expect(detected.occurrences).toBe(4);
    expect(detected.confidence).toBeLessThan(1); // the outlier is reflected, not hidden
  });

  test('income and expenses for the same payee stay separate', () => {
    const rows = [...series('2026-07-01', 30, 3, -50_000, 'Northwind'), ...series('2026-07-15', 30, 3, 50_000, 'Northwind')];
    const detected = detectRecurring(rows).filter((item) => item.description === 'Northwind');
    expect(detected).toHaveLength(2);
    expect(detected.map((d) => Math.sign(d.amountCents)).sort()).toEqual([-1, 1]);
  });

  test('orders by monthly impact, so the biggest mover is first', () => {
    const detected = detectRecurring([
      ...series('2026-07-05', 30, 4, -1_599, 'Netflix'),
      ...series('2026-07-03', 30, 4, -150_000, 'Acme Home Loans'),
      ...series('2026-07-01', 7, 8, -2_000, 'Coffee Shop'),
    ]);
    expect(detected.map((d) => d.description)).toEqual(['Acme Home Loans', 'Coffee Shop', 'Netflix']);
  });

  test('is deterministic and never invents a proposal from nothing', () => {
    expect(detectRecurring([])).toEqual([]);
    const rows = series('2026-07-03', 14, 5, 250_000, 'Acme Corp');
    expect(detectRecurring(rows)).toEqual(detectRecurring([...rows].reverse()));
  });
});

describe('estimateIrregular', () => {
  const TODAY = '2026-09-30';

  test('averages what is spent on things that do not repeat', () => {
    const recurring = series('2026-07-03', 30, 3, -100_000, 'Acme Home Loans', 'Housing');
    const oneOffs = [
      tx('2026-07-10', -30_000, 'Random Shop', 'Shopping'),
      tx('2026-08-12', -60_000, 'Another Shop', 'Shopping'),
      tx('2026-09-14', -90_000, 'Third Shop', 'Shopping'),
    ];
    const rows = [...recurring, ...oneOffs];
    // $1,800 over 90 days → $600/month. The mortgage is excluded: it is already predicted.
    expect(estimateIrregular(rows, detectRecurring(rows), TODAY).spendCentsPerMonth).toBe(60_000);
  });

  test('ignores own-account moves and anything outside the window, but keeps irregular income', () => {
    const rows = [
      tx('2026-09-01', 500_000, 'Paycheck', 'Income'),
      tx('2026-09-02', -20_000, 'Card payment', 'Credit Card Payments'),
      tx('2026-09-03', -10_000, 'Moving money', 'Transfers'),
      tx('2025-01-01', -99_000, 'Ancient History', 'Shopping'),
      tx('2026-09-04', -30_000, 'Groceries', 'Groceries'),
    ];
    const { incomeCentsPerMonth, spendCentsPerMonth, internalNetCentsPerMonth } = estimateIrregular(rows, [], TODAY);
    // Own-account moves are neither — but for one account they are real money out.
    expect(internalNetCentsPerMonth).toBe(-10_000); // −$200 − $100 over 90 days
    expect(spendCentsPerMonth).toBe(10_000); // only the $300 of groceries, over 90 days
    // Irregular income counts too, or the forecast would be lopsided.
    expect(incomeCentsPerMonth).toBe(166_667); // the $5,000 paycheque, over 90 days
  });

  test('is zero when everything that happens is already predicted', () => {
    const rows = series('2026-07-03', 30, 3, -100_000, 'Acme Home Loans', 'Housing');
    expect(estimateIrregular(rows, detectRecurring(rows), TODAY)).toMatchObject({
      incomeCentsPerMonth: 0,
      spendCentsPerMonth: 0,
      internalNetCentsPerMonth: 0,
      spendByCategory: [],
    });
  });
});

describe('estimateIrregular — where the everyday money goes', () => {
  test('breaks spending down by category, biggest first, as monthly figures', () => {
    const rows = [
      tx('2026-07-10', -60_000, 'Hy-Vee', 'Groceries'),
      tx('2026-08-10', -60_000, 'Fareway', 'Groceries'),
      tx('2026-09-10', -60_000, 'Hy-Vee', 'Groceries'),
      tx('2026-08-20', -30_000, 'Olive Garden', 'Dining & Takeout'),
    ];
    const { spendByCategory } = estimateIrregular(rows, [], '2026-09-30');
    expect(spendByCategory).toEqual([
      { category: 'Groceries', centsPerMonth: 60_000 },
      { category: 'Dining & Takeout', centsPerMonth: 10_000 },
    ]);
  });

  test('reports how far a month can swing, from the lightest and heaviest 30-day stretch', () => {
    const rows = [tx('2026-07-05', -10_000, 'A', 'Shopping'), tx('2026-08-05', -90_000, 'B', 'Shopping'), tx('2026-09-05', -50_000, 'C', 'Shopping')];
    expect(estimateIrregular(rows, [], '2026-09-30').spendRange).toEqual({ lowCents: 10_000, highCents: 90_000 });
  });
});

describe('detectRecurring — anchoring on the slot a payment covered', () => {
  test('REGRESSION: a monthly bill last paid a day early projects next month, not the next day', () => {
    const rows = ['2026-06-10', '2026-07-10', '2026-08-09'].map((date) => tx(date, -8_000, 'Phone Co', 'Phone & Internet'));
    const phone = find(detectRecurring(rows), 'Phone Co')!;
    expect(phone.rule.startDate).toBe('2026-08-10'); // the slot Aug 9 was paying
    const projected = projectFutureOccurrences([phone.rule], [], '2026-08-09', '2026-08-10', '2026-10-31').map((o) => o.date);
    // The Aug 10 slot is the one already paid; it may appear here only because nothing reconciles it in this raw call.
    expect(projected.filter((d) => d > '2026-08-10')).toEqual(['2026-09-10', '2026-10-10']);
  });

  test('a twice-monthly payment early for the 15th covers the 15th; the next is the 1st', () => {
    const rows = ['2026-06-01', '2026-06-15', '2026-07-01', '2026-07-15', '2026-08-01', '2026-08-14'].map((date) => tx(date, 180_000, 'Payroll', 'Income'));
    const pay = find(detectRecurring(rows), 'Payroll')!;
    // One early payment (the 14th) does not turn twice-monthly into every-two-weeks.
    expect(pay.rule.frequency).toEqual({ kind: 'semimonthly', days: [1, 15] });
    expect(pay.rule.startDate).toBe('2026-08-15');
  });

  test('a payment made early across a month boundary still belongs to the right month', () => {
    const rows = ['2026-06-01', '2026-07-01', '2026-07-30'].map((date) => tx(date, -50_000, 'Rent', 'Housing')); // Aug 1 paid on Jul 30
    expect(find(detectRecurring(rows), 'Rent')!.rule.startDate).toBe('2026-08-01');
  });
});

describe('detectRecurring — monthly by the calendar', () => {
  test('a bill paid on a different day each month is still monthly (and not smeared as everyday spending)', () => {
    // A pattern seen on real data: Jul 3, Aug 12, Sep 14 — gaps of 40 and 33 days.
    const rows = ['2026-07-03', '2026-08-12', '2026-09-14'].map((date) => tx(date, -150_000, 'Acme Home Loans', 'Housing'));
    const mortgage = find(detectRecurring(rows), 'Acme Home Loans')!;
    expect(mortgage.rule.frequency).toEqual({ kind: 'monthlyDay', day: 12 });
    expect(estimateIrregular(rows, detectRecurring(rows), '2026-09-20').spendByCategory).toEqual([]);
  });

  test('skipping a month breaks the calendar rule (two payments, then a gap, is not monthly)', () => {
    const rows = ['2026-05-03', '2026-06-12', '2026-08-14'].map((date) => tx(date, -150_000, 'Irregular Co', 'Housing'));
    expect(find(detectRecurring(rows), 'Irregular Co')).toBeUndefined();
  });
});

describe('detectRecurring — every two weeks vs twice a month', () => {
  // Every start date in a year, so the answer never depends on which day the suite runs.
  const starts = Array.from({ length: 365 }, (_, i) => addDaysISO('2026-01-01', i));

  test.each([4, 6])('REGRESSION: pay every 14 days is "every 2 weeks" whatever day it starts (%i sightings)', (count) => {
    const misread = starts.filter((start) => {
      const pay = find(detectRecurring(series(start, 14, count, 150_000, 'Acme Corp', 'Income')), 'Acme Corp');
      return pay?.cadenceLabel !== 'every 2 weeks';
    });
    expect(misread).toEqual([]);
  });

  /** Paydays on fixed days of the month, moved to the Friday before when they fall on a weekend. */
  const businessDay = (iso: string) => {
    const weekday = new Date(`${iso}T12:00:00Z`).getUTCDay();
    return weekday === 6 ? addDaysISO(iso, -1) : weekday === 0 ? addDaysISO(iso, -2) : iso;
  };
  const monthsOf2026 = Array.from({ length: 10 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`);

  test.each(monthsOf2026)('the 1st and the 15th, weekend-shifted, stay twice a month (from %s)', (month) => {
    const dates: string[] = [];
    for (let m = 0; m < 3; m += 1) {
      const first = new Date(`${month}-01T12:00:00Z`);
      first.setUTCMonth(first.getUTCMonth() + m);
      const ym = first.toISOString().slice(0, 7);
      dates.push(businessDay(`${ym}-01`), businessDay(`${ym}-15`));
    }
    const pay = find(detectRecurring(dates.map((date) => tx(date, 180_000, 'Payroll Inc', 'Income'))), 'Payroll Inc')!;
    expect(pay.rule.frequency).toEqual({ kind: 'semimonthly', days: [1, 15] });
  });

  test('the 15th and the last day of the month stay twice a month', () => {
    const dates = ['2026-04-15', '2026-04-30', '2026-05-15', '2026-05-29', '2026-06-15', '2026-06-30', '2026-07-15', '2026-07-31'];
    const pay = find(detectRecurring(dates.map((date) => tx(date, 180_000, 'Payroll Inc', 'Income'))), 'Payroll Inc')!;
    expect(pay.rule.frequency).toEqual({ kind: 'semimonthly', days: [15, 31] });
  });

  test('an early 1st paid on the 31st is still the 1st — the 31st and the 1st are neighbours', () => {
    const dates = ['2026-07-01', '2026-07-15', '2026-07-31', '2026-08-14', '2026-09-01', '2026-09-15'];
    const pay = find(detectRecurring(dates.map((date) => tx(date, 180_000, 'Payroll Inc', 'Income'))), 'Payroll Inc')!;
    expect(pay.rule.frequency).toEqual({ kind: 'semimonthly', days: [1, 15] });
  });
});

describe('detectRecurring — the day of the month wraps at month end', () => {
  test('REGRESSION: rent due on the 1st and sometimes paid on the 30th or 31st is "monthly on the 1st", not the 16th', () => {
    const rows = ['2026-06-30', '2026-08-01', '2026-08-31', '2026-10-01'].map((date) => tx(date, -150_000, 'Acme Property Mgmt', 'Housing'));
    const rent = find(detectRecurring(rows), 'Acme Property Mgmt')!;
    expect(rent.rule.frequency).toEqual({ kind: 'monthlyDay', day: 1 });
    expect(rent.rule.startDate).toBe('2026-10-01');
  });

  test('a bill due on the 1st, paid early whenever the 1st is a weekend, is monthly on the 1st', () => {
    const rows = ['2026-07-31', '2026-09-01', '2026-10-01', '2026-10-30'].map((date) => tx(date, -150_000, 'Acme Property Mgmt', 'Housing'));
    const rent = find(detectRecurring(rows), 'Acme Property Mgmt')!;
    expect(rent.rule.frequency).toEqual({ kind: 'monthlyDay', day: 1 });
  });
});

describe('detectRecurring — the latest sighting of any amount', () => {
  test('a price rise after the rhythm is still the latest payment to that payee', () => {
    const rows = [...series('2026-04-10', 30, 5, -1_549, 'Streamy', 'Subscriptions & Streaming'), tx('2026-09-10', -1_799, 'Streamy', 'Subscriptions & Streaming')];
    const streamy = find(detectRecurring(rows), 'Streamy')!;
    expect(streamy.lastDate).toBe('2026-08-08');
    expect(streamy.lastSeen).toBe('2026-09-10');
  });
});
