import { beforeEach, describe, expect, test } from 'vitest';
import { descriptionKey } from '../../server/ai/descriptionKey';
import { analyzeHistory, projectPlan } from '../../src/services/planForecast';
import { getTestBackend, resetTestBackend, type TestBackend } from '../support/backend';

// The same phone bill, before and after the bank started masking the payment id with X's.
const PRINTED = 'WITHDRAWAL ACH PHONE CO WIRELESS TYPE: PAYMENTS ID: 5550001234 CO: PHONE CO WIRELESS';
const MASKED = 'WITHDRAWAL ACH PHONE CO WIRELESS TYPE: PAYMENTS ID: XXXXXX1234 CO: PHONE CO WIRELESS';

describe('numbers the bank masks with X are still numbers', () => {
  test('a masked id, store number or phone is the same kind of transaction as a printed one', () => {
    expect(descriptionKey(MASKED)).toBe(descriptionKey(PRINTED));
    expect(descriptionKey('DEBIT CARD CORNER CAFE #XXXXX XXX-XXX-0100 KS')).toBe(descriptionKey('DEBIT CARD CORNER CAFE #03021 555-123-0100 KS'));
    // Words keep their X's.
    expect(descriptionKey('DEBIT CARD EXXON 1234')).toContain('EXXON');
    expect(descriptionKey('XXL OUTFITTERS')).toBe('XXL OUTFITTERS');
  });
});

describe('REGRESSION: a bill paid under a masked id is paid', () => {
  let backend: TestBackend;
  beforeEach(async () => {
    await resetTestBackend();
    backend = await getTestBackend();
  });

  test('the payment keeps the payee name learned for the bill, so the saved rule sees it and nothing is overdue', async () => {
    const checking = await backend.repos.createAccount({ name: 'Checking', startingBalanceCents: 500_000, startingBalanceDate: '2026-10-16', createdAt: '' });
    // What the AI learned from the printed form (the masked form was learned separately, under another name).
    await backend.db.query(
      `INSERT INTO ai_description_categories (description_key, merchant, category, confidence, model) VALUES ($1, 'Phone Co Wireless', 'Phone & Internet', 0.95, 'm'), ($2, 'Phone Co', 'Phone & Internet', 0.9, 'm')`,
      [descriptionKey(PRINTED), `${descriptionKey(PRINTED).replace('ID: ##', 'ID: XXXXXX##')}`],
    );
    const paid = (date: string, description: string) => ({ accountId: checking, date, description, amountCents: -21_500, source: 'simplefin' as const, createdAt: '' });
    await backend.repos.bulkCreateTransactions([
      paid('2026-06-01', PRINTED), paid('2026-07-01', PRINTED), paid('2026-07-31', PRINTED), paid('2026-08-31', PRINTED),
      paid('2026-10-01', MASKED),
    ]);
    await backend.repos.createRule({ accountId: checking, description: 'Phone Co Wireless', amountCents: -21_500, category: 'Phone & Internet', frequency: { kind: 'monthlyDay', day: 1 }, startDate: '2026-09-01', createdAt: '' });

    const today = '2026-10-16';
    const transactions = await backend.repos.listTransactionsThrough(today);
    expect(transactions.find((tx) => tx.date === '2026-10-01')).toMatchObject({ merchant: 'Phone Co Wireless' });
    const analysis = analyzeHistory({ accounts: await backend.repos.listAccounts(), transactions, rules: await backend.repos.listRules(), exceptions: [], today });
    expect(projectPlan(analysis, { months: 1 }).overdue).toEqual([]);
  });
});
