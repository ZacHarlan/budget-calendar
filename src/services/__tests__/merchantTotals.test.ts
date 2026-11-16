import { describe, expect, test } from 'vitest';
import type { EnrichedTransaction } from '../../types';
import { summarizeByMerchant } from '../merchantTotals';

let nextId = 1;
const hit = (description: string, amountCents: number, merchant?: string): EnrichedTransaction => ({
  id: nextId++,
  accountId: 1,
  date: '2026-08-10',
  description,
  amountCents,
  source: 'simplefin',
  createdAt: '2026-08-10T00:00:00.000Z',
  ...(merchant !== undefined && { merchant }),
});

describe('summarizeByMerchant', () => {
  test('totals each store and ranks them by what they actually cost', () => {
    const { merchants } = summarizeByMerchant([
      hit('WITHDRAWAL POS #123456 TARGET T-1234 MAPLE GROVES KS', -4_000, 'Target'),
      hit('WITHDRAWAL POS #123456 TARGET T-1234 MAPLE GROVES KS', -8_000, 'Target'),
      hit('WITHDRAWAL POS #123456 WAL-MART #1234 ELMORE KS', -6_000, 'Walmart'),
      hit('DEBIT CARD AMAZON.COM*AB1 SEATTLE WA', -1_000, 'Amazon'),
    ]);
    expect(merchants).toEqual([
      { merchant: 'Target', spentCents: 12_000, refundedCents: 0, netCents: 12_000, count: 2 },
      { merchant: 'Walmart', spentCents: 6_000, refundedCents: 0, netCents: 6_000, count: 1 },
      { merchant: 'Amazon', spentCents: 1_000, refundedCents: 0, netCents: 1_000, count: 1 },
    ]);
  });

  test('a refund reduces what that store cost, and is reported separately', () => {
    const { merchants } = summarizeByMerchant([
      hit('DEBIT CARD SOME STORE 1234 ELMORE KS', -10_000, 'Some Store'),
      hit('WITHDRAWAL ADJUSTMENT DEBIT CARD CREDIT VOUCHER SOME STORE ELMORE KS', 7_500, 'Some Store'),
      hit('DEBIT CARD OTHER SHOP 1234 ELMORE KS', -5_000, 'Other Shop'),
    ]);
    // Net ranks Other Shop first even though Some Store's gross was larger.
    expect(merchants.map((m) => [m.merchant, m.netCents])).toEqual([['Other Shop', 5_000], ['Some Store', 2_500]]);
    expect(merchants[1]).toMatchObject({ spentCents: 10_000, refundedCents: 7_500, count: 2 });
  });

  test('every transaction is counted exactly once, and the totals match the category total', () => {
    const rows = [hit('A 1 KS', -100, 'A'), hit('B 2 KS', -250, 'B'), hit('A 3 KS', 50, 'A')];
    const { named, merchants } = summarizeByMerchant(rows);
    expect(named).toHaveLength(rows.length);
    expect(merchants.reduce((sum, m) => sum + m.count, 0)).toBe(rows.length);
    expect(merchants.reduce((sum, m) => sum + m.spentCents, 0)).toBe(350);
    expect(merchants.reduce((sum, m) => sum + m.refundedCents, 0)).toBe(50);
  });

  test('without an AI name, the bank text is parsed rather than shown raw', () => {
    const { named, merchants } = summarizeByMerchant([
      hit('WITHDRAWAL POS #123456 HY-VEE MAPLE GRO HY VEE D MAPLE GROVES KS', -8_000),
      hit('DEBIT CARD HY-VEE MAPLE GROVES 1234 MAPLE GROVES KS', -2_000),
      hit('DEBIT CARD CASEYS 12345 ASHTON KS', -3_000),
    ]);
    // Both Hy-Vee spellings collapse into one store.
    expect(merchants.map((m) => [m.merchant, m.count])).toEqual([['Hy-Vee', 2], ["Casey's", 1]]);
    expect(named[0]!.displayMerchant).toBe('Hy-Vee');
  });

  test('the AI\'s name wins over the parsed one, so the breakdown matches the report', () => {
    const { merchants } = summarizeByMerchant([
      hit('WITHDRAWAL ACH SUNRISE FAMILY CH TYPE: PAYMENT ID: 1 CO: SUNRISE FAMILY CH', -4_540, 'Sunrise Family Chiropractic'),
    ]);
    expect(merchants[0]!.merchant).toBe('Sunrise Family Chiropractic');
  });

  test('handles an empty category and unnamed rows without producing a blank label', () => {
    expect(summarizeByMerchant([])).toEqual({ named: [], merchants: [] });
    const { merchants } = summarizeByMerchant([hit('   ', -100), hit('   ', -100, '  ')]);
    expect(merchants).toEqual([{ merchant: '(no description)', spentCents: 200, refundedCents: 0, netCents: 200, count: 2 }]);
  });

  test('is deterministic: equal-cost stores keep a stable alphabetical order', () => {
    const rows = [hit('Z 1 KS', -500, 'Zeta'), hit('A 2 KS', -500, 'Alpha'), hit('M 3 KS', -500, 'Mu')];
    expect(summarizeByMerchant(rows).merchants.map((m) => m.merchant)).toEqual(['Alpha', 'Mu', 'Zeta']);
    expect(summarizeByMerchant([...rows].reverse()).merchants.map((m) => m.merchant)).toEqual(['Alpha', 'Mu', 'Zeta']);
  });
});
