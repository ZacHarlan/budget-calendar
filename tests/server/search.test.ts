import { beforeEach, describe, expect, test } from 'vitest';
import { descriptionKey, descriptionKeySql } from '../../server/ai/descriptionKey';
import { getTestBackend, resetTestBackend, type TestBackend } from '../support/backend';

let backend: TestBackend;
let checking: number;
let visa: number;

const FIXTURES = [
  'WITHDRAWAL ACH SUNRISE FAMILY CH TYPE: PAYMENT ID: 1234567890 CO: SUNRISE FAMILY CH',
  'WITHDRAWAL ACH VENMO TYPE: PAYMENT ID: 1234567890 CO: VENMO NAME: JANE Q DOE',
  'DEBIT CARD HY-VEE MAPLE GROVES 1234 MAPLE GROVES KS',
  'debit card   mixed Case   99 place',
  'DEBIT CARD 100% JUICE_BAR 5 KANSAS CITY KS',
  // The bank masks numbers with X's: the same kind of transaction as when it printed them.
  'WITHDRAWAL ACH PHONE CO WIRELESS TYPE: PAYMENTS ID: XXXXXX1234 CO: PHONE CO WIRELESS',
  'DEBIT CARD CORNER CAFE #XXXXX XXX-XXX-0100 KS',
  // Words with X in them are words: XXL, EXXON, BOX, an X on its own.
  'DEBIT CARD EXXON 12345 XXL OUTFITTERS BOX99 X STORE',
];

beforeEach(async () => {
  await resetTestBackend();
  backend = await getTestBackend();
  const account = (name: string) => backend.repos.createAccount({ name, startingBalanceCents: 0, startingBalanceDate: '2026-01-01', createdAt: '' });
  checking = await account('Checking');
  visa = await account('Visa');
  const tx = (accountId: number, date: string, description: string, amountCents: number, category?: string) =>
    ({ accountId, date, description, amountCents, category, source: 'simplefin' as const, createdAt: '' });
  await backend.repos.bulkCreateTransactions([
    tx(checking, '2026-07-05', FIXTURES[0]!, -5_000),
    tx(checking, '2026-08-02', FIXTURES[0]!.replace('1234567890', '9999999999'), -7_500),
    tx(checking, '2026-09-06', FIXTURES[0]!, -4_599),
    tx(checking, '2026-08-10', FIXTURES[1]!, -2_000),
    tx(checking, '2026-08-11', FIXTURES[2]!, -8_421, 'Food'),
    tx(visa, '2026-08-12', FIXTURES[2]!.replace('1234', '5678'), -4_599),
    tx(checking, '2026-08-13', FIXTURES[4]!, -900),
  ]);
  // What an AI report would have learned about two of these shapes.
  for (const [raw, merchant, category] of [[FIXTURES[0]!, 'Sunrise Family Church', 'Giving'], [FIXTURES[2]!, 'Hy-Vee', 'Groceries']] as const) {
    await backend.db.query(
      `INSERT INTO ai_description_categories (description_key, merchant, category, confidence, model) VALUES ($1, $2, $3, 0.9, 'm')`,
      [descriptionKey(raw), merchant, category],
    );
  }
});

const search = (query: string, accountId?: number) => backend.repos.searchTransactions(query, accountId === undefined ? undefined : [accountId]);
const dates = async (query: string, accountId?: number) => (await search(query, accountId)).hits.map((hit) => hit.date);

describe('descriptionKey SQL/TypeScript parity', () => {
  test('the SQL expression yields exactly the TypeScript key (the AI-name join depends on it)', async () => {
    for (const raw of FIXTURES) {
      const { rows } = await backend.db.query<{ key: string }>(`SELECT ${descriptionKeySql('$1::text')} AS key`, [raw]);
      expect(rows[0]!.key, raw).toBe(descriptionKey(raw));
    }
  });
});

describe('searchTransactions', () => {
  test('"when did we pay sunrise": every payment across all months, newest first, with totals', async () => {
    const result = await search('sunrise');
    expect(result.hits.map((hit) => [hit.date, hit.amountCents])).toEqual([['2026-09-06', -4_599], ['2026-08-02', -7_500], ['2026-07-05', -5_000]]);
    expect(result).toMatchObject({ totalCount: 3, totalCents: -17_099, firstDate: '2026-07-05', lastDate: '2026-09-06' });
    expect(result.hits[0]).toMatchObject({ merchant: 'Sunrise Family Church', effectiveCategory: 'Giving', accountId: checking });
  });

  test('matches the AI\'s clean merchant name and category, not just the bank text', async () => {
    expect(await dates('church')).toHaveLength(3); // "CHURCH" never appears in the bank text ("… FAMILY CH")
    expect(await dates('giving')).toHaveLength(3);
  });

  test('the user\'s own category is searchable and wins as the effective category', async () => {
    const result = await search('food');
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]).toMatchObject({ date: '2026-08-11', effectiveCategory: 'Food', merchant: 'Hy-Vee' });
    // …while the uncategorized Hy-Vee row falls back to the AI's.
    expect((await search('groceries')).hits.map((h) => h.date)).toEqual(['2026-08-12']);
  });

  test.each(['hy-vee', 'hy vee', 'hyvee', 'HY-VEE', '  Hy-Vee  '])('punctuation, spacing and case do not matter: %j', async (query) => {
    expect(await dates(query)).toEqual(['2026-08-12', '2026-08-11']);
  });

  test('several words must all match', async () => {
    expect(await dates('sunrise payment')).toHaveLength(3);
    expect(await dates('sunrise venmo')).toEqual([]);
  });

  test('an amount finds charges of exactly that size, either sign', async () => {
    expect(await dates('45.99')).toEqual(['2026-09-06', '2026-08-12']);
    expect(await dates('$45.99')).toEqual(['2026-09-06', '2026-08-12']);
    expect(await dates('84.21')).toEqual(['2026-08-11']);
  });

  test('can be narrowed to the account being viewed', async () => {
    expect(await dates('hy-vee', visa)).toEqual(['2026-08-12']);
    expect(await dates('hy-vee', checking)).toEqual(['2026-08-11']);
  });

  test('LIKE wildcards in the query are literal, never patterns', async () => {
    expect(await dates('100%')).toEqual(['2026-08-13']);
    expect(await dates('%')).toEqual([]);
    expect(await dates('_')).toEqual([]);
    expect(await dates("'; DROP TABLE transactions; --")).toEqual([]);
    expect((await search('sunrise')).totalCount).toBe(3); // table still there
  });

  test('blank or punctuation-only queries match nothing', async () => {
    expect(await search('   ')).toEqual({ hits: [], totalCount: 0, totalCents: 0 });
    expect(await search('--')).toEqual({ hits: [], totalCount: 0, totalCents: 0 });
  });

  test('returns at most 200 hits but totals cover every match', async () => {
    const many = Array.from({ length: 230 }, (_, i) => ({
      accountId: checking, date: '2026-05-01', description: `DEBIT CARD BULKTEST ${i}`, amountCents: -100, source: 'import' as const, createdAt: '',
    }));
    await backend.repos.bulkCreateTransactions(many);
    const result = await search('bulktest');
    expect(result.hits).toHaveLength(200);
    expect(result).toMatchObject({ totalCount: 230, totalCents: -23_000 });
  });

  test('is reachable through the validated RPC endpoint', async () => {
    const call = (args: unknown[]) =>
      backend.app.fetch(new Request('http://localhost/api/rpc/searchTransactions', { method: 'POST', body: JSON.stringify({ args }), headers: { 'Content-Type': 'application/json' } }));
    const ok = await call(['sunrise', null]);
    expect(((await ok.json()) as { result: { totalCount: number } }).result.totalCount).toBe(3);
    expect((await call(['x'.repeat(101)])).status).toBe(400);
    expect((await call([42])).status).toBe(400);
  });
});
