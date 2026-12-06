import { beforeEach, describe, expect, test } from 'vitest';
import { computeAggregates } from '../../server/ai/aggregates';
import { AiError, type AiClient, type AiToolRequest } from '../../server/ai/client';
import { descriptionKey } from '../../server/ai/descriptionKey';
import { fakeAi, getTestBackend, resetTestBackend, type TestBackend } from '../support/backend';
import { db } from '../support/testDb';

/** A deterministic "model": classifies by keyword and records everything it was sent. */
function makeFakeAi(overrides: { failOn?: string } = {}) {
  const sent: AiToolRequest<unknown>[] = [];
  const client: AiClient = {
    model: 'anthropic.claude-opus-5',
    async callTool<T>(request: AiToolRequest<T>) {
      sent.push(request as AiToolRequest<unknown>);
      if (overrides.failOn === request.tool.name) throw new AiError('auth', 'Bedrock rejected the request (HTTP 403).');
      const usage = { inputTokens: 1_000, outputTokens: 200, requests: 1 };
      if (request.tool.name === 'record_categories') {
        const items = JSON.parse(request.user.slice(request.user.indexOf('['))) as { key: string }[];
        const classify = (key: string) =>
          /HY-VEE/.test(key) ? ['Hy-Vee', 'Groceries', 0.95]
          : /NETFLIX/.test(key) ? ['Netflix', 'Subscriptions & Streaming', 0.95]
          : /PAYROLL/.test(key) ? ['Acme Corp', 'Income', 0.9]
          : /TRANSFER/.test(key) ? ['Internal transfer', 'Transfers', 0.99]
          : /COURTESY PAY/.test(key) ? ['Overdraft fee', 'Fees & Interest', 0.9]
          : ['Mystery', 'Other', 0.3];
        const data = { items: items.map(({ key }) => { const [merchant, category, confidence] = classify(key); return { key, merchant, category, confidence }; }) };
        return { data: request.schema.parse(data), usage };
      }
      return {
        data: request.schema.parse({
          summary: 'You spent less than you earned.',
          insights: [{ title: 'Groceries lead', detail: 'Hy-Vee is the top merchant.', kind: 'info' }],
          subscriptions: [{ merchant: 'Netflix', monthlyCents: 1_599 }],
          anomalies: [],
          suggestions: [{ title: 'Review streaming', detail: 'One service found.' }],
        }),
        usage,
      };
    },
  };
  return { client, sent };
}

let backend: TestBackend;
let accountId: number;

beforeEach(async () => {
  await resetTestBackend();
  backend = await getTestBackend();
  accountId = await backend.repos.createAccount({ name: 'Checking', startingBalanceCents: 0, startingBalanceDate: '2026-06-01', createdAt: '' });
  const tx = (date: string, description: string, amountCents: number, category?: string) =>
    ({ accountId, date, description, amountCents, category, source: 'simplefin' as const, createdAt: '' });
  await backend.repos.bulkCreateTransactions([
    tx('2026-07-01', 'DEPOSIT ACH ACME CORP TYPE: PAYROLL ID: 1234567890 CO: ACME CORP NAME: JANE Q DOE', 300_000),
    tx('2026-07-03', 'DEBIT CARD HY-VEE MAPLE GROVES 1234 MAPLE GROVES KS', -8_000),
    tx('2026-07-17', 'DEBIT CARD HY-VEE MAPLE GROVES 5678 MAPLE GROVES KS', -12_000),
    tx('2026-06-05', 'RECURRING WITHDRAWAL BILL PAYMENT #111111 NETFLIX.COM 866-5797172 CA', -1_599),
    tx('2026-07-05', 'RECURRING WITHDRAWAL BILL PAYMENT #222222 NETFLIX.COM 866-5797172 CA', -1_599),
    tx('2026-08-05', 'RECURRING WITHDRAWAL BILL PAYMENT #333333 NETFLIX.COM 866-5797172 CA', -1_599),
    tx('2026-07-10', 'WITHDRAWAL HOME BANKING TRANSFER TO LOAN LL', -50_000),
    tx('2026-07-11', 'WITHDRAWAL COURTESY PAY FEE', -3_000),
    tx('2026-07-12', 'DEBIT CARD UNKNOWN PLACE 999 NOWHERE KS', -2_500),
    // The user already categorized this one: the model must never override it.
    tx('2026-07-20', 'DEBIT CARD HY-VEE MAPLE GROVES 1234 MAPLE GROVES KS', -4_000, 'Party supplies'),
  ]);
});

const run = async () => {
  await backend.reports.start('2026-06-01', '2026-08-31');
  await backend.reports.whenIdle();
  return (await backend.reports.latest())!;
};

describe('descriptionKey — what leaves this machine', () => {
  test('masks every digit and drops the account holder\'s name', () => {
    const key = descriptionKey('WITHDRAWAL ACH VENMO TYPE: PAYMENT ID: 1234567890 CO: VENMO NAME: JANE Q DOE');
    expect(key).toBe('WITHDRAWAL ACH VENMO TYPE: PAYMENT ID: ## CO: VENMO');
  });

  test('rows differing only by numbers share one key', () => {
    expect(descriptionKey('DEBIT CARD HY-VEE MAPLE GROVES 1234 MAPLE GROVES KS')).toBe(descriptionKey('debit card  hy-vee maple groves 98 MAPLE GROVES KS'));
  });
});

describe('AI report run', () => {
  test('produces a stored report whose numbers are computed in code', async () => {
    fakeAi.client = makeFakeAi().client;
    const report = await run();
    expect(report).toMatchObject({ status: 'ok', model: 'anthropic.claude-opus-5', periodStart: '2026-06-01', periodEnd: '2026-08-31' });
    expect(report.usage).toEqual({ inputTokens: 2_000, outputTokens: 400, requests: 2 });

    const { aggregates, narrative, newlyCategorized } = report.payload!;
    expect(newlyCategorized).toBe(6);
    expect(narrative.summary).toBe('You spent less than you earned.');
    expect(aggregates).toMatchObject({
      transactionCount: 10,
      incomeCents: 300_000,
      // 8000 + 12000 + 3×1599 + 3000 + 2500 + 4000 — the 50 000 transfer is excluded
      spendingCents: 34_297,
      netCents: 265_703,
      internalTransferCents: 50_000,
      feesCents: 3_000,
    });
    expect(aggregates.byCategory.find((c) => c.category === 'Groceries')).toMatchObject({ spentCents: 20_000, count: 2 });
    // The user's own category wins over the model's "Groceries".
    expect(aggregates.byCategory.find((c) => c.category === 'Party supplies')).toMatchObject({ spentCents: 4_000 });
    expect(aggregates.byCategory.some((c) => c.category === 'Transfers')).toBe(false);
    expect(aggregates.byMonth.map((m) => m.month)).toEqual(['2026-06', '2026-07', '2026-08']);
    expect(aggregates.topMerchants[0]).toMatchObject({ merchant: 'Hy-Vee', spentCents: 24_000 });
    expect(aggregates.recurring).toEqual([
      { merchant: 'Netflix', category: 'Subscriptions & Streaming', typicalCents: 1_599, cadenceDays: 31, count: 3, lastDate: '2026-08-05' },
    ]);
  });

  test('PRIVACY: only masked description shapes and aggregates are sent — no ids, names, or raw rows', async () => {
    const { client, sent } = makeFakeAi();
    fakeAi.client = client;
    await run();

    const everything = sent.map((request) => request.user).join('\n');
    expect(everything).not.toMatch(/JANE|DOE/i);
    expect(everything).not.toMatch(/1234567890|866-5797172|111111/);
    const categorizeRequest = sent.find((request) => request.tool.name === 'record_categories')!;
    const items = JSON.parse(categorizeRequest.user.slice(categorizeRequest.user.indexOf('['))) as { key: string }[];
    // Amounts are numbers by design; a description key must not carry a single digit.
    for (const { key } of items) expect(key).not.toMatch(/\d/);
    expect(categorizeRequest.user).toContain('DEBIT CARD HY-VEE MAPLE GROVES ## MAPLE GROVES KS');
  });

  test('a description shape is classified once, ever: the next run only writes the narrative', async () => {
    const first = makeFakeAi();
    fakeAi.client = first.client;
    await run();
    expect(first.sent.map((r) => r.tool.name)).toEqual(['record_categories', 'record_insights']);

    const second = makeFakeAi();
    fakeAi.client = second.client;
    const report = await run();
    expect(second.sent.map((r) => r.tool.name)).toEqual(['record_insights']);
    expect(report.payload!.newlyCategorized).toBe(0);
  });

  test('a model failure is recorded with its safe message, and the last good report survives', async () => {
    fakeAi.client = makeFakeAi().client;
    const good = await run();
    fakeAi.client = makeFakeAi({ failOn: 'record_insights' }).client;
    const failed = await run();

    expect(failed).toMatchObject({ status: 'error', error: 'Bedrock rejected the request (HTTP 403).' });
    expect(failed.payload).toBeUndefined();
    expect((await backend.reports.latestCompleted())?.id).toBe(good.id);
  });

  test('an unexpected crash never leaks its message', async () => {
    fakeAi.client = { model: 'm', callTool: async () => { throw new Error('secret connection string'); } };
    expect(await run()).toMatchObject({ status: 'error', error: 'The analysis hit an unexpected error. Try again.' });
  });

  test('refuses to start unconfigured, empty, or twice at once', async () => {
    await expect(backend.reports.start('2026-06-01', '2026-08-31')).rejects.toMatchObject({ code: 'not-configured' });

    fakeAi.client = makeFakeAi().client;
    await backend.reports.start('2026-06-01', '2026-08-31');
    await expect(backend.reports.start('2026-06-01', '2026-08-31')).rejects.toMatchObject({ code: 'busy' });
    await backend.reports.whenIdle();

    await backend.reports.start('2030-01-01', '2030-01-31');
    await backend.reports.whenIdle();
    expect(await backend.reports.latest()).toMatchObject({ status: 'error', error: expect.stringMatching(/no transactions/) });
  });

  test('runs left "running" by a server restart are closed out', async () => {
    await backend.db.query(`INSERT INTO ai_reports (status, period_start, period_end, model) VALUES ('running', '2026-06-01', '2026-06-30', 'm')`);
    await backend.reports.failInterruptedRuns();
    expect(await backend.reports.latest()).toMatchObject({ status: 'error', error: expect.stringMatching(/restarted/) });
  });
});

describe('live figures and drill-down (never call the model)', () => {
  test('aggregatesFor recomputes any period from the database with already-learned categories', async () => {
    const { client, sent } = makeFakeAi();
    fakeAi.client = client;
    await run(); // learns the categories once
    const requestsAfterRun = sent.length;

    const july = await backend.reports.aggregatesFor('2026-07-01', '2026-07-31');
    expect(july).toMatchObject({ periodStart: '2026-07-01', periodEnd: '2026-07-31', transactionCount: 8, incomeCents: 300_000, internalTransferCents: 50_000 });
    expect(july.byMonth.map((m) => m.month)).toEqual(['2026-07']);
    expect(july.byCategory.find((c) => c.category === 'Subscriptions & Streaming')).toMatchObject({ spentCents: 1_599, count: 1 });
    expect(sent).toHaveLength(requestsAfterRun);
  });

  test('before anything is learned, rows are Uncategorized rather than hidden', async () => {
    const figures = await backend.reports.aggregatesFor('2026-06-01', '2026-08-31');
    expect(figures.uncategorizedCount).toBe(9); // all but the one the user categorized
    expect(figures.byCategory.map((c) => c.category).sort()).toEqual(['Party supplies', 'Uncategorized']);
  });

  test('a category\'s transactions add up to exactly its figure in the report', async () => {
    fakeAi.client = makeFakeAi().client;
    await run();
    const figures = await backend.reports.aggregatesFor('2026-06-01', '2026-08-31');

    for (const row of figures.byCategory) {
      const transactions = await backend.repos.listTransactionsByCategory('2026-06-01', '2026-08-31', row.category);
      expect(transactions, row.category).toHaveLength(row.count);
      expect(transactions.reduce((sum, t) => sum + (t.amountCents < 0 ? -t.amountCents : 0), 0), row.category).toBe(row.spentCents);
    }
    const groceries = await backend.repos.listTransactionsByCategory('2026-06-01', '2026-08-31', 'Groceries');
    expect(groceries.map((t) => [t.date, t.amountCents, t.merchant])).toEqual([['2026-07-17', -12_000, 'Hy-Vee'], ['2026-07-03', -8_000, 'Hy-Vee']]);
    // The Hy-Vee row the user filed under "Party supplies" is there, not under Groceries.
    expect((await backend.repos.listTransactionsByCategory('2026-06-01', '2026-08-31', 'Party supplies')).map((t) => t.amountCents)).toEqual([-4_000]);
    // Narrowing the period narrows the list.
    expect(await backend.repos.listTransactionsByCategory('2026-08-01', '2026-08-31', 'Groceries')).toEqual([]);
  });

  test('the write-up shown for a period is the one written for it', async () => {
    fakeAi.client = makeFakeAi().client;
    await backend.reports.start('2026-07-01', '2026-07-15');
    await backend.reports.whenIdle();
    const written = (await backend.reports.latest())!;

    // Same start, viewed a few days later in the month: still applies.
    expect((await backend.reports.latestCompleted({ periodStart: '2026-07-01', periodEnd: '2026-07-20' }))?.id).toBe(written.id);
    // A different month, or a window the write-up reaches beyond: does not.
    expect(await backend.reports.latestCompleted({ periodStart: '2026-08-01', periodEnd: '2026-08-31' })).toBeNull();
    expect(await backend.reports.latestCompleted({ periodStart: '2026-07-01', periodEnd: '2026-07-10' })).toBeNull();
  });
});

describe('one account at a time (the header\'s account filter)', () => {
  const addCard = async () => {
    const card = await backend.repos.createAccount({ name: 'Card', kind: 'debt', startingBalanceCents: 0, startingBalanceDate: '2026-06-01', createdAt: '' });
    await backend.repos.bulkCreateTransactions([
      { accountId: card, date: '2026-07-04', description: 'DEBIT CARD HY-VEE MAPLE GROVES 1234 MAPLE GROVES KS', amountCents: -6_000, source: 'simplefin', createdAt: '' },
    ]);
    return card;
  };

  test('figures and drill-downs for one account count only its rows — and still add up exactly', async () => {
    fakeAi.client = makeFakeAi().client;
    const card = await addCard();
    await run();
    const all = await backend.reports.aggregatesFor('2026-06-01', '2026-08-31');
    const cardOnly = await backend.reports.aggregatesFor('2026-06-01', '2026-08-31', [card]);
    const checkingOnly = await backend.reports.aggregatesFor('2026-06-01', '2026-08-31', [accountId]);
    expect(cardOnly).toMatchObject({ transactionCount: 1, spendingCents: 6_000, incomeCents: 0 });
    expect(checkingOnly.spendingCents + cardOnly.spendingCents).toBe(all.spendingCents);
    // Several accounts, as the page asks for them ("?accountIds=…"): both of them are everything here.
    const both = (await (await backend.app.fetch(new Request(`http://localhost/api/ai/summary?periodStart=2026-06-01&periodEnd=2026-08-31&accountIds=${card},${accountId}`))).json()) as typeof all;
    expect(both).toMatchObject({ transactionCount: all.transactionCount, spendingCents: all.spendingCents, incomeCents: all.incomeCents });

    for (const [figures, id] of [[cardOnly, card], [checkingOnly, accountId]] as const) {
      for (const row of figures.byCategory) {
        const transactions = await backend.repos.listTransactionsByCategory('2026-06-01', '2026-08-31', row.category, [id]);
        expect(transactions.every((t) => t.accountId === id)).toBe(true);
        expect(transactions.reduce((sum, t) => sum + (t.amountCents < 0 ? -t.amountCents : 0), 0), row.category).toBe(row.spentCents);
      }
    }
  });

  test('a write-up belongs to exactly the accounts it was written for (or to all of them)', async () => {
    fakeAi.client = makeFakeAi().client;
    const card = await addCard();
    await backend.reports.start('2026-06-01', '2026-08-31', [card]);
    await backend.reports.whenIdle();
    const written = (await backend.reports.latest())!;
    expect(written).toMatchObject({ status: 'ok', accountIds: [card] });
    expect(written.payload?.aggregates.transactionCount).toBe(1);

    const period = { periodStart: '2026-06-01', periodEnd: '2026-08-31' };
    expect((await backend.reports.latestCompleted({ ...period, accountIds: [card] }))?.id).toBe(written.id);
    expect(await backend.reports.latestCompleted(period)).toBeNull();
    expect(await backend.reports.latestCompleted({ ...period, accountIds: [accountId] })).toBeNull();

    // Several: the same accounts in any order are the same write-up; other accounts are not.
    const savings = await backend.repos.createAccount({ name: 'Northwind Savings', startingBalanceCents: 0, startingBalanceDate: '2026-06-01', createdAt: '' });
    await backend.reports.start('2026-06-01', '2026-08-31', [card, accountId]);
    await backend.reports.whenIdle();
    const pair = (await backend.reports.latest())!;
    expect(pair.accountIds).toEqual([Math.min(card, accountId), Math.max(card, accountId)]);
    expect((await backend.reports.latestCompleted({ ...period, accountIds: [accountId, card] }))?.id).toBe(pair.id);
    expect(await backend.reports.latestCompleted({ ...period, accountIds: [card, savings] })).toBeNull();

    // Deleting an account takes the write-ups that covered it, as it takes its transactions.
    await backend.repos.deleteAccount(card);
    expect(await backend.reports.latestCompleted({ ...period, accountIds: [accountId, card] })).toBeNull();
    expect(await backend.reports.latestCompleted({ ...period, accountIds: [card] })).toBeNull();
  });
});

describe('correct — the user fixes what the model learned', () => {
  const hyvee = async () => (await db.transactions.toArray()).filter((t) => t.description.includes('HY-VEE'));

  test('one fix covers every transaction of that kind, in figures and drill-down, and the model cannot undo it', async () => {
    const first = makeFakeAi();
    fakeAi.client = first.client;
    await run();
    const [anyHyvee] = await hyvee();

    expect(await backend.reports.correct(anyHyvee!.id!, 'Hy-Vee Pharmacy', 'Healthcare')).toEqual({ matchingTransactions: 3, updatedTransactions: 0 });

    const figures = await backend.reports.aggregatesFor('2026-06-01', '2026-08-31');
    expect(figures.byCategory.find((c) => c.category === 'Groceries')).toBeUndefined();
    expect(figures.byCategory.find((c) => c.category === 'Healthcare')).toMatchObject({ spentCents: 20_000, count: 2 });
    expect(figures.topMerchants[0]).toMatchObject({ merchant: 'Hy-Vee Pharmacy' });
    // …while the row the user filed themselves stays exactly where they put it.
    expect(figures.byCategory.find((c) => c.category === 'Party supplies')).toMatchObject({ spentCents: 4_000 });
    expect((await backend.repos.listTransactionsByCategory('2026-06-01', '2026-08-31', 'Healthcare')).map((t) => t.merchant)).toEqual(['Hy-Vee Pharmacy', 'Hy-Vee Pharmacy']);

    // A later run re-sends nothing for that shape and leaves the correction alone.
    const second = makeFakeAi();
    fakeAi.client = second.client;
    await run();
    expect(second.sent.map((r) => r.tool.name)).toEqual(['record_insights']);
    expect((await backend.reports.aggregatesFor('2026-06-01', '2026-08-31')).byCategory.some((c) => c.category === 'Groceries')).toBe(false);
  });

  test('rows that had the OLD AI category applied follow the fix; a category the user chose is never touched', async () => {
    fakeAi.client = makeFakeAi().client;
    await run();
    await backend.reports.applyCategories(); // writes "Groceries" onto the two uncategorized Hy-Vee rows
    const [anyHyvee] = await hyvee();

    expect(await backend.reports.correct(anyHyvee!.id!, 'Hy-Vee Pharmacy', 'Healthcare')).toEqual({ matchingTransactions: 3, updatedTransactions: 2 });
    expect((await hyvee()).map((t) => t.category)).toEqual(['Healthcare', 'Healthcare', 'Party supplies']);
  });

  test('works for a kind the model never saw, records when it happened, and rejects a missing transaction', async () => {
    const [anyHyvee] = await hyvee();
    expect((await backend.reports.status()).lastCorrectionAt).toBeUndefined();
    expect(await backend.reports.correct(anyHyvee!.id!, 'Hy-Vee', 'Groceries')).toEqual({ matchingTransactions: 3, updatedTransactions: 0 });
    expect((await backend.reports.status()).lastCorrectionAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    await expect(backend.reports.correct(999_999, 'X', 'Other')).rejects.toMatchObject({ code: 'not-found' });
  });
});

describe('applyCategories', () => {
  test('fills only uncategorized rows, skips low-confidence guesses, never overwrites the user', async () => {
    fakeAi.client = makeFakeAi().client;
    await run();
    expect(await backend.reports.applyCategories()).toEqual({ updated: 8 });

    const byDescription = (fragment: string) => db.transactions.toArray().then((txs) => txs.filter((t) => t.description.includes(fragment)).map((t) => t.category));
    expect(await byDescription('HY-VEE')).toEqual(['Groceries', 'Groceries', 'Party supplies']);
    expect(await byDescription('UNKNOWN PLACE')).toEqual([undefined]); // confidence 0.3 → left for the user
    expect(await backend.reports.applyCategories()).toEqual({ updated: 0 }); // idempotent
  });
});

describe('computeAggregates', () => {
  test('irregular or one-off charges are not called recurring', () => {
    const rows = ['2026-06-01', '2026-06-04', '2026-07-20'].map((date) => ({ date, amountCents: -5_000, merchant: 'Hy-Vee', category: 'Groceries' }));
    expect(computeAggregates(rows, '2026-06-01', '2026-07-31').recurring).toEqual([]);
  });

  test('refunds reduce nothing silently: they count as inflow in their own category', () => {
    const rows = [
      { date: '2026-06-01', amountCents: -10_000, merchant: 'Target', category: 'Shopping' },
      { date: '2026-06-03', amountCents: 2_500, merchant: 'Target', category: 'Shopping' },
    ];
    expect(computeAggregates(rows, '2026-06-01', '2026-06-30').byCategory).toEqual([{ category: 'Shopping', spentCents: 10_000, incomeCents: 2_500, count: 2 }]);
  });
});
