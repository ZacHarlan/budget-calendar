import { describe, expect, test } from 'vitest';
import type { EnrichedTransaction, Receipt } from '../../types';
import { matchReceipt, receiptSpending } from '../receipts';

let nextId = 1;
const tx = (date: string, amountCents: number, description: string, extra: Partial<EnrichedTransaction> = {}): EnrichedTransaction => ({
  id: nextId++, accountId: 1, date, description, amountCents, source: 'simplefin', createdAt: '', effectiveCategory: 'Shopping', ...extra,
});
const receipt = (overrides: Partial<Receipt> = {}): Receipt => ({
  id: nextId++, sourceFile: 'r.jpg', source: 'picture', status: 'read', items: [], createdAt: '', date: '2026-09-10', totalCents: 12_345, merchant: 'Fabrikam Market', ...overrides,
});

describe('matchReceipt', () => {
  test('its exact total, posted on the day or a few days after', () => {
    const charge = tx('2026-09-12', -12_345, 'FABRIKAM MARKET #55');
    expect(matchReceipt(receipt(), [tx('2026-09-12', -12_346, 'FABRIKAM MARKET'), charge, tx('2026-08-20', -12_345, 'FABRIKAM MARKET')], new Set())).toBe(charge.id);
  });

  test('two equally good charges: no guess', () => {
    const rows = [tx('2026-09-11', -12_345, 'OTHER SHOP'), tx('2026-09-11', -12_345, 'ANOTHER SHOP')];
    expect(matchReceipt(receipt(), rows, new Set())).toBeNull();
  });

  test('the store’s name breaks a tie', () => {
    const named = tx('2026-09-13', -12_345, 'FABRIKAM MARKET');
    expect(matchReceipt(receipt(), [tx('2026-09-11', -12_345, 'OTHER SHOP'), named], new Set())).toBe(named.id);
  });

  test('a restaurant charge with the tip added matches only when the name does too', () => {
    const dinner = receipt({ merchant: 'Northwind Bistro', totalCents: 4_000 });
    const withTip = tx('2026-09-11', -4_800, 'NORTHWIND BISTRO');
    expect(matchReceipt(dinner, [withTip], new Set())).toBe(withTip.id);
    expect(matchReceipt(dinner, [tx('2026-09-11', -4_800, 'SOMEWHERE ELSE')], new Set())).toBeNull();
    expect(matchReceipt(dinner, [tx('2026-09-11', -6_000, 'NORTHWIND BISTRO')], new Set())).toBeNull(); // 50%: not a tip
  });

  test('never a transaction another receipt has, a transfer, or money coming in', () => {
    const taken = tx('2026-09-11', -12_345, 'FABRIKAM MARKET');
    expect(matchReceipt(receipt(), [taken], new Set([taken.id!]))).toBeNull();
    expect(matchReceipt(receipt(), [tx('2026-09-11', -12_345, 'CARD PAYMENT', { effectiveCategory: 'Credit Card Payments' })], new Set())).toBeNull();
    expect(matchReceipt(receipt(), [tx('2026-09-11', 12_345, 'REFUND')], new Set())).toBeNull();
    expect(matchReceipt(receipt({ date: undefined }), [tx('2026-09-11', -12_345, 'FABRIKAM MARKET')], new Set())).toBeNull();
  });
});

describe('receiptSpending', () => {
  test('what the receipts in a period say was bought: by item category, and the top items', () => {
    const receipts = [
      receipt({ date: '2026-09-02', items: [{ description: 'Milk', amountCents: 399, category: 'Groceries' }, { description: 'Paper towels', amountCents: 1_599, category: 'Home & Garden' }] }),
      receipt({ date: '2026-09-09', items: [{ description: 'milk', amountCents: 399, category: 'Groceries' }, { description: 'Coupon', amountCents: -100, category: 'Groceries' }] }),
      receipt({ date: '2026-08-30', items: [{ description: 'Old', amountCents: 5_000, category: 'Shopping' }] }), // outside the period
      receipt({ date: '2026-09-05', status: 'error', items: [{ description: 'Unread', amountCents: 9_999, category: 'Shopping' }] }),
    ];
    const summary = receiptSpending(receipts, '2026-09-01', '2026-09-30');
    expect(summary).toMatchObject({ receiptCount: 2, totalCents: 399 + 1_599 + 399 - 100 });
    expect(summary.byCategory).toEqual([
      { category: 'Home & Garden', cents: 1_599, items: 1 },
      { category: 'Groceries', cents: 698, items: 3 },
    ]);
    expect(summary.topItems[1]).toEqual({ description: 'Milk', cents: 798, count: 2 });
  });
});
