import type { AiAggregates, AiRecurringCharge, ISODate } from '../../src/types';
import { INTERNAL_CATEGORIES, UNCATEGORIZED } from './categories';

/** A transaction joined with its effective category and clean merchant name. */
export interface CategorizedTransaction {
  date: ISODate;
  amountCents: number;
  merchant: string;
  category: string;
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
};

const dayNumber = (iso: ISODate): number => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 86_400_000;

/**
 * Charges that repeat: the same merchant, ≥3 outflows of a similar size
 * (within 15% of the median) at a steady rhythm (weekly … yearly).
 */
function findRecurring(rows: CategorizedTransaction[]): AiRecurringCharge[] {
  const byMerchant = new Map<string, CategorizedTransaction[]>();
  for (const row of rows) {
    if (row.amountCents >= 0 || INTERNAL_CATEGORIES.has(row.category)) continue;
    const list = byMerchant.get(row.merchant) ?? [];
    list.push(row);
    byMerchant.set(row.merchant, list);
  }

  const recurring: AiRecurringCharge[] = [];
  for (const [merchant, charges] of byMerchant) {
    if (charges.length < 3) continue;
    const typical = median(charges.map((c) => -c.amountCents));
    const similar = charges.filter((c) => Math.abs(-c.amountCents - typical) <= typical * 0.15).sort((a, b) => a.date.localeCompare(b.date));
    if (similar.length < 3) continue;
    const gaps = similar.slice(1).map((c, i) => dayNumber(c.date) - dayNumber(similar[i]!.date));
    const cadence = median(gaps);
    const steady = gaps.filter((gap) => Math.abs(gap - cadence) <= Math.max(3, cadence * 0.25)).length >= gaps.length * 0.6;
    if (cadence < 6 || cadence > 370 || !steady) continue;
    recurring.push({
      merchant,
      category: similar.at(-1)!.category,
      typicalCents: typical,
      cadenceDays: cadence,
      count: similar.length,
      lastDate: similar.at(-1)!.date,
    });
  }
  return recurring.sort((a, b) => b.typicalCents / b.cadenceDays - a.typicalCents / a.cadenceDays).slice(0, 25);
}

/** All the numbers in a report. Pure: same rows in, same aggregates out. */
export function computeAggregates(rows: CategorizedTransaction[], periodStart: ISODate, periodEnd: ISODate): AiAggregates {
  const categories = new Map<string, { spentCents: number; incomeCents: number; count: number }>();
  const months = new Map<string, { incomeCents: number; spendingCents: number }>();
  const merchants = new Map<string, { category: string; spentCents: number; count: number }>();
  let incomeCents = 0;
  let spendingCents = 0;
  let internalTransferCents = 0;
  let feesCents = 0;
  let uncategorizedCount = 0;

  for (const row of rows) {
    if (row.category === UNCATEGORIZED) uncategorizedCount += 1;
    if (INTERNAL_CATEGORIES.has(row.category)) {
      internalTransferCents += Math.abs(row.amountCents);
      continue;
    }
    const category = categories.get(row.category) ?? { spentCents: 0, incomeCents: 0, count: 0 };
    const month = months.get(row.date.slice(0, 7)) ?? { incomeCents: 0, spendingCents: 0 };
    category.count += 1;
    if (row.amountCents >= 0) {
      incomeCents += row.amountCents;
      category.incomeCents += row.amountCents;
      month.incomeCents += row.amountCents;
    } else {
      const spent = -row.amountCents;
      spendingCents += spent;
      category.spentCents += spent;
      month.spendingCents += spent;
      if (row.category === 'Fees & Interest') feesCents += spent;
      const merchant = merchants.get(row.merchant) ?? { category: row.category, spentCents: 0, count: 0 };
      merchant.spentCents += spent;
      merchant.count += 1;
      merchants.set(row.merchant, merchant);
    }
    categories.set(row.category, category);
    months.set(row.date.slice(0, 7), month);
  }

  return {
    periodStart,
    periodEnd,
    transactionCount: rows.length,
    incomeCents,
    spendingCents,
    netCents: incomeCents - spendingCents,
    internalTransferCents,
    feesCents,
    uncategorizedCount,
    byCategory: [...categories].map(([category, totals]) => ({ category, ...totals })).sort((a, b) => b.spentCents - a.spentCents || b.incomeCents - a.incomeCents),
    byMonth: [...months].map(([month, totals]) => ({ month, ...totals })).sort((a, b) => a.month.localeCompare(b.month)),
    topMerchants: [...merchants].map(([merchant, totals]) => ({ merchant, ...totals })).sort((a, b) => b.spentCents - a.spentCents).slice(0, 15),
    recurring: findRecurring(rows),
    largest: rows
      .filter((row) => row.amountCents < 0 && !INTERNAL_CATEGORIES.has(row.category))
      .sort((a, b) => a.amountCents - b.amountCents)
      .slice(0, 10)
      .map(({ date, merchant, category, amountCents }) => ({ date, merchant, category, amountCents })),
  };
}
