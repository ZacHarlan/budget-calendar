import { writeFileSync } from 'node:fs';
import { beforeEach, describe, expect, test } from 'vitest';
import type { AiClient, AiToolRequest } from '../../server/ai/client';
import { weeklyFacts } from '../../server/ai/weeklyAssessment';
import { renderDigestEmail } from '../../src/services/alerts';
import type { Account, AlertDigest, EnrichedTransaction } from '../../src/types';
import { alertClock, fakeAi, getTestBackend, resetTestBackend, smtpUpstream, type TestBackend } from '../support/backend';
import { systemPrompt } from '../../server/ai/prompts';

// A Monday: the figures run through Sunday.
const MONDAY = '2026-09-28';

const checking: Account = { id: 1, name: 'Northwind Bank – CHECKING (4821)', kind: 'deposit', startingBalanceCents: 300_000, startingBalanceDate: MONDAY, createdAt: '' };
const card: Account = { id: 2, name: 'Acme Card (7390)', kind: 'debt', startingBalanceCents: -80_000, startingBalanceDate: MONDAY, createdAt: '' };
let nextId = 1;
const tx = (date: string, amountCents: number, category: string, accountId = 1, description = 'SOMEWHERE #5512'): EnrichedTransaction => ({
  id: nextId++, accountId, date, description, amountCents, source: 'simplefin', createdAt: '', effectiveCategory: category,
});

const history = [
  tx('2026-06-01', -1_000, 'Groceries'), // the data begins in June
  // The week before last (Sep 14–20) and last week (Sep 21–27).
  tx('2026-09-15', -10_000, 'Groceries'),
  tx('2026-09-16', 200_000, 'Income', 1, 'ACH DEPOSIT ACME CORP PAYROLL NAME: JANE DOE'),
  tx('2026-09-22', -25_000, 'Groceries'),
  tx('2026-09-23', -4_000, 'Dining & Takeout'),
  tx('2026-09-24', -50_000, 'Credit Card Payments'), // a card payment is not spending
  tx('2026-09-24', 50_000, 'Credit Card Payments', 2, 'PAYMENT - THANK YOU'),
  tx(MONDAY, -99_900, 'Shopping'), // today is still happening: not counted
];

describe('weeklyFacts: what the check-in may say', () => {
  const facts = weeklyFacts({ accounts: [checking, card], transactions: history, today: MONDAY });

  test('last week against the week before, worked out to the cent, card payments left out', () => {
    expect(facts.figures_through).toBe('2026-09-27');
    const week = facts.week_over_week as Record<string, any>;
    expect(week.available).toBe(true);
    expect(week.last_7_days).toMatchObject({ spending: '$290.00', income: '$0.00' });
    expect(week.the_7_days_before).toMatchObject({ spending: '$100.00', income: '$2,000.00' });
    expect(week.change).toMatchObject({ spending: '+$190.00', spending_percent: '+190%' });
    expect(week.biggest_category_changes[0]).toMatchObject({ category: 'Groceries', change: '+$150.00', change_percent: '+150%' });
  });

  test('a comparison the history cannot support is marked, not guessed', () => {
    expect(facts.year_over_year).toMatchObject({ available: false, why: expect.stringContaining('2026-06-01') });
    const firstOfMonth = weeklyFacts({ accounts: [checking], transactions: history, today: '2026-10-01' });
    expect(firstOfMonth.month_to_date).toMatchObject({ available: false, why: expect.stringContaining('only just begun') });
  });

  test('what the accounts that hold money have, and what is owed, now and before', () => {
    expect(facts.money_in_accounts_that_hold_money).toMatchObject({ now: expect.stringMatching(/^\$/), change_over_30_days: expect.any(String) });
    expect(facts.owed_on_cards_and_loans).toMatchObject({ now: expect.stringMatching(/^\$/) });
  });

  test('PRIVACY: totals only — no account names or numbers, no bank text, no names, no ids', () => {
    const sent = JSON.stringify(facts);
    for (const secret of ['Northwind', '4821', '7390', 'Acme', 'JANE DOE', 'SOMEWHERE', '5512', 'PAYMENT - THANK YOU']) expect(sent).not.toContain(secret);
    expect(sent).not.toMatch(/"(id|accountId)"/);
  });
});

describe('the check-in in the Monday email', () => {
  let backend: TestBackend;
  const requests: AiToolRequest<unknown>[] = [];
  const checkIn = { headline: 'A heavier grocery week', summary: 'Spending rose; saving held.', points: [{ title: 'Groceries up', detail: '+$150.00 on the week before.', tone: 'watch' }] };
  const model = (answer: () => unknown): AiClient => ({
    model: 'anthropic.claude-opus-5-5',
    callTool: async (request) => {
      requests.push(request as AiToolRequest<unknown>);
      return { data: answer() as never, usage: { inputTokens: 10, outputTokens: 5, requests: 1 } };
    },
  });
  const enable = (aiAssessment: boolean) =>
    backend.repos.saveSettings({
      lowBalanceThresholdCents: 0,
      alerts: { enabled: true, lowBalance: true, billsDue: true, overdue: true, weekly: true, aiAssessment, sendHour: 7 },
    });

  beforeEach(async () => {
    await resetTestBackend();
    backend = await getTestBackend();
    requests.length = 0;
    writeFileSync(backend.envPath, 'GMAIL_ADDRESS=pat@example.com\nGMAIL_APP_PASSWORD=abcdefghijklmnop\n');
    alertClock.now = () => new Date(`${MONDAY}T08:00:00`).getTime();
    const id = await backend.repos.createAccount({ name: 'Checking', startingBalanceCents: 300_000, startingBalanceDate: '2026-06-01', createdAt: '' });
    for (const row of history.filter((row) => row.accountId === 1)) {
      await backend.repos.createTransaction({ accountId: id, date: row.date, description: row.description, amountCents: row.amountCents, source: 'simplefin', createdAt: '', category: row.effectiveCategory });
    }
  });

  test('switched on: written once for the week, from the figures, and in the email', async () => {
    fakeAi.client = model(() => checkIn);
    await enable(true);
    expect(await backend.alerts.runIfDue()).toMatchObject({ ran: true, status: 'sent' });
    const email = smtpUpstream.sent[0]!.message;
    expect(email.text).toContain("HOW YOU'RE DOING");
    expect(email.text).toContain('A heavier grocery week');
    expect(email.text).toContain('Written by Claude Opus 5.5 from your totals');
    expect(requests).toHaveLength(1);
    expect(requests[0]!.user).toContain('"week_over_week"');

    // A test email the same week reuses it: the model is not paid twice.
    await backend.alerts.sendTest();
    expect(requests).toHaveLength(1);
    expect(smtpUpstream.sent[1]!.message.text).toContain('A heavier grocery week');
  });

  test('written with the user’s check-in instructions (Settings › AI › Prompts), the figure rules added after them', async () => {
    fakeAi.client = model(() => checkIn);
    await enable(true);
    await backend.repos.saveAiPrompts({ weekly: 'Sound like a coach.' });
    await backend.alerts.runIfDue();
    expect(requests[0]!.system).toBe(systemPrompt('weekly', 'Sound like a coach.'));
    expect(requests[0]!.system).toContain('never compute new ones');
  });

  test('REGRESSION: an edited check-in prompt is used on the next email, not next week; the same prompt is not paid for twice', async () => {
    fakeAi.client = model(() => checkIn);
    await enable(true);
    await backend.alerts.sendTest();
    expect(requests).toHaveLength(1);
    await backend.repos.saveAiPrompts({ weekly: 'Sound like a coach.' });
    await backend.alerts.sendTest();
    expect(requests).toHaveLength(2);
    expect(requests[1]!.system).toBe(systemPrompt('weekly', 'Sound like a coach.'));
    await backend.alerts.sendTest();
    expect(requests).toHaveLength(2);
  });

  test('switched off (the default): no model call, no section', async () => {
    fakeAi.client = model(() => checkIn);
    await enable(false);
    await backend.alerts.sendTest();
    expect(requests).toEqual([]);
    expect(smtpUpstream.sent[0]!.message.text).not.toContain("HOW YOU'RE DOING");
  });

  test('when the AI fails, the email still goes, without it', async () => {
    fakeAi.client = model(() => {
      throw new Error('Bedrock unavailable, token abc');
    });
    await enable(true);
    expect(await backend.alerts.runIfDue()).toMatchObject({ ran: true, status: 'sent' });
    expect(smtpUpstream.sent[0]!.message.text).not.toContain("HOW YOU'RE DOING");
  });

  test('a preview never calls the model', async () => {
    fakeAi.client = model(() => checkIn);
    await enable(true);
    expect((await backend.alerts.preview()).weekly?.assessment).toBeUndefined();
    expect(requests).toEqual([]);
  });
});

test('the check-in is HTML-escaped in the email', () => {
  const digest = {
    alerts: [],
    weekly: {
      key: 'weekly|2026-W40',
      safeToSpend: { applicable: false, amountCents: 0, untilDate: MONDAY, lowDate: MONDAY, lowBalanceCents: 0, thresholdCents: 0 },
      billsNextWeek: [],
      lows: [],
      assessment: { headline: '<b>Big</b> week', summary: 'Fine & good', points: [], modelName: 'Claude Opus 5.5' },
    },
  } satisfies AlertDigest;
  const { html } = renderDigestEmail(digest, 'http://localhost:5173');
  expect(html).toContain('&lt;b&gt;Big&lt;/b&gt; week');
  expect(html).toContain('Fine &amp; good');
});
