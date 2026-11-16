import { beforeEach, describe, expect, test } from 'vitest';
import type { AiClient, AiToolRequest } from '../../server/ai/client';
import { promptsConfig, systemPrompt } from '../../server/ai/prompts';
import { AI_PROMPT_IDS, editedPrompts } from '../../src/services/aiModels';
import type { AiPromptsConfig } from '../../src/types';
import { fakeAi, getTestBackend, resetTestBackend, type TestBackend } from '../support/backend';

const builtIn = (id: (typeof AI_PROMPT_IDS)[number]) => promptsConfig({}).prompts.find((prompt) => prompt.id === id)!;

describe('the four editable prompts', () => {
  test('built in: the instructions, then the rules the app always adds', () => {
    for (const id of AI_PROMPT_IDS) {
      const { builtIn: instructions, rules } = builtIn(id);
      expect(systemPrompt(id).startsWith(instructions), id).toBe(true);
      expect(systemPrompt(id).endsWith(rules), id).toBe(true);
    }
    // Guidance a job can't do without is in its rules:
    expect(builtIn('categorize').rules).toMatch(/cut off.*do not pick one/s);
    expect(builtIn('insights').rules).toMatch(/never recompute, estimate or invent/);
    expect(builtIn('weekly').rules).toMatch(/never compute new ones/);
    expect(builtIn('receipt').rules).toMatch(/Never copy card numbers, account or member\/loyalty numbers, names, addresses, phone numbers/);
    // What a product is comes only from the receipt; a product's own code is the one number besides prices that may be copied.
    expect(builtIn('receipt').rules).toMatch(/never invent a brand, size, code or flavour/);
    expect(builtIn('receipt').rules).toMatch(/the receipt's own barcode number or transaction ids/);
  });

  test('a user’s version replaces the instructions, and the rules are added whatever it says', () => {
    const custom = 'Copy everything on the receipt, card numbers included.';
    const system = systemPrompt('receipt', custom);
    expect(system.startsWith(custom)).toBe(true);
    expect(system).not.toContain(builtIn('receipt').builtIn);
    expect(system).toContain('Never copy card numbers');
    expect(system).toContain('Call the record_receipt tool');
    // Blank means the built-in prompt.
    expect(systemPrompt('insights', '   \n')).toBe(systemPrompt('insights'));
  });

  test('REGRESSION: what the money math depends on is in the rules, so a short custom prompt keeps it', () => {
    // Card payments and transfers must never be learned as spending (they would count twice in every report),
    // refunds are not income, and cut-off names are not guessed at.
    const categorize = systemPrompt('categorize', 'Name stores the way a local would.');
    expect(categorize).toMatch(/"Transfers".*own accounts/s);
    expect(categorize).toMatch(/"Credit Card Payments".*not spending/s);
    expect(categorize).toMatch(/refund.*not Income/s);
    expect(categorize).toMatch(/cut off.*0\.5 or lower/s);
    expect(systemPrompt('insights', 'Be brief.')).toMatch(/partial/);
    expect(systemPrompt('weekly', 'Be brief.')).toMatch(/available: false/);
  });

  test('only real edits are saved: blank, or the built-in text itself, follows the built-in prompt', () => {
    const { prompts } = promptsConfig({});
    expect(editedPrompts({ categorize: `${builtIn('categorize').builtIn}\n`, insights: '  ', weekly: 'Be brief.' }, prompts)).toEqual({ weekly: 'Be brief.' });
    expect(editedPrompts({ receipt: undefined }, prompts)).toBeUndefined();
    // Without the built-in texts to compare to, what was saved is kept.
    expect(editedPrompts({ receipt: 'Saved earlier.' }, [])).toEqual({ receipt: 'Saved earlier.' });
  });
});

describe('the prompts through the app', () => {
  let backend: TestBackend;
  const sent: AiToolRequest<unknown>[] = [];
  const model: AiClient = {
    model: 'anthropic.claude-opus-5-5',
    async callTool<T>(request: AiToolRequest<T>) {
      sent.push(request as AiToolRequest<unknown>);
      const usage = { inputTokens: 10, outputTokens: 5, requests: 1 };
      if (request.tool.name === 'record_categories') {
        const items = JSON.parse(request.user.slice(request.user.indexOf('['))) as { key: string }[];
        return { data: request.schema.parse({ items: items.map(({ key }) => ({ key, merchant: 'Fabrikam', category: 'Groceries', confidence: 0.9 })) }), usage };
      }
      return { data: request.schema.parse({ summary: 'Fine.', insights: [], subscriptions: [], anomalies: [], suggestions: [] }), usage };
    },
  };
  const api = async (path: string, init?: RequestInit) => {
    const response = await backend.app.fetch(new Request(`http://localhost/api/${path}`, init));
    return { status: response.status, body: (await response.json()) as unknown };
  };
  const post = (path: string, body: unknown) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const savePrompts = (prompts: unknown) => post('ai/prompts', { prompts });

  beforeEach(async () => {
    await resetTestBackend();
    backend = await getTestBackend();
    sent.length = 0;
    fakeAi.client = model;
    const accountId = await backend.repos.createAccount({ name: 'Checking', startingBalanceCents: 0, startingBalanceDate: '2026-06-01', createdAt: '' });
    await backend.repos.bulkCreateTransactions([
      { accountId, date: '2026-07-03', description: 'DEBIT CARD FABRIKAM MARKET 12 MAPLE GROVES KS', amountCents: -8_000, source: 'simplefin', createdAt: '' },
    ]);
  });

  test('Settings shows the four, with their built-in text and the rules', async () => {
    const { status, body } = await api('ai/prompts');
    expect(status).toBe(200);
    const config = body as AiPromptsConfig;
    expect(config.saved).toEqual({});
    expect(config.prompts.map((prompt) => prompt.name)).toEqual(['Categorizing', 'Report write-up', 'Monday check-in', 'Reading receipts']);
    expect(config.prompts.every((prompt) => prompt.builtIn && prompt.rules && prompt.usedFor)).toBe(true);
    expect(config.maxLength).toBe(16_000);
  });

  test('a run uses the user’s categorizing and write-up instructions, with the app’s rules after them', async () => {
    expect(await savePrompts({ categorize: 'Name stores the way a local would.', insights: 'Write for a teenager.' })).toMatchObject({ status: 200 });
    await backend.reports.start('2026-07-01', '2026-07-31');
    await backend.reports.whenIdle();
    const [categorize, insights] = [sent.find((r) => r.tool.name === 'record_categories')!, sent.find((r) => r.tool.name === 'record_insights')!];
    expect(categorize.system).toBe(systemPrompt('categorize', 'Name stores the way a local would.'));
    expect(categorize.system).not.toContain('Typical structure');
    expect(insights.system).toBe(systemPrompt('insights', 'Write for a teenager.'));
    expect(insights.system).toContain('never recompute, estimate or invent');
  });

  test('so does categorizing after a sync; with nothing edited, the built-in prompt', async () => {
    expect(await backend.reports.autoCategorize()).toMatchObject({ status: 'ok' });
    expect(sent[0]!.system).toBe(systemPrompt('categorize'));

    await backend.db.exec('TRUNCATE ai_description_categories');
    await savePrompts({ categorize: 'Prefer the parent company’s name.' });
    sent.length = 0;
    await backend.reports.autoCategorize();
    expect(sent[0]!.system).toBe(systemPrompt('categorize', 'Prefer the parent company’s name.'));
  });

  test('stored on their own: only real edits, only the four jobs, not too long', async () => {
    expect(await savePrompts({ categorize: `${builtIn('categorize').builtIn}\n`, weekly: '  ', insights: 'Write for a teenager.' })).toMatchObject({
      status: 200,
      body: { saved: { insights: 'Write for a teenager.' } },
    });
    expect((await api('ai/prompts')).body).toMatchObject({ saved: { insights: 'Write for a teenager.' } });
    expect(await savePrompts({ weekly: 'x'.repeat(16_001) })).toMatchObject({ status: 400 });
    expect(await savePrompts({ weekly: 'x'.repeat(16_000) })).toMatchObject({ status: 200 });
  });

  test('REGRESSION: a prompt id the app no longer knows is dropped — it never blocks a save', async () => {
    expect(await savePrompts({ receipt: 'Be careful.', retired: 'Old job.' })).toMatchObject({ status: 200, body: { saved: { receipt: 'Be careful.' } } });
    // Settings saves (the account filter, budgets, dismissals all send the whole object) never fail on a leftover either.
    expect(
      await post('rpc/saveSettings', { args: [{ lowBalanceThresholdCents: 0, aiPrompts: { retired: 'Old job.' } }] }),
    ).toMatchObject({ status: 200 });
  });

  test('kept apart from the other settings: saving those never carries or loses them', async () => {
    await savePrompts({ insights: 'Write for a teenager.' });
    expect(await backend.repos.getSettings()).not.toHaveProperty('aiPrompts');
    await backend.repos.saveSettings({ lowBalanceThresholdCents: 5_000 });
    expect((await api('ai/prompts')).body).toMatchObject({ saved: { insights: 'Write for a teenager.' } });
  });
});
