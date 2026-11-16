import { chmodSync, existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { AiClient, AiToolRequest } from '../../server/ai/client';
import { systemPrompt } from '../../server/ai/prompts';
import { MAX_READS_PER_CHECK } from '../../server/receipts/receiptService';
import type { Receipt, ReceiptsOverview } from '../../src/types';
import { fakeAi, getTestBackend, receiptsInbox, resetTestBackend, type TestBackend } from '../support/backend';

let backend: TestBackend;
let checking: number;
const requests: AiToolRequest<unknown>[] = [];
/** What the "model" reads off each picture, by the picture's bytes. */
const readings = new Map<string, unknown>();

const reading = (overrides: Record<string, unknown> = {}) => ({
  is_receipt: true,
  merchant: 'Fabrikam Market',
  date: '2026-09-10',
  total: '42.17',
  subtotal: '39.50',
  tax: '2.67',
  tip: null,
  items: [
    { description: 'Whole milk', quantity: 2, amount: '7.98', category: 'Groceries' },
    { description: 'Paper towels', quantity: 1, amount: '31.52', category: 'Home & Garden' },
  ],
  confidence: 0.93,
  ...overrides,
});

const model: AiClient = {
  model: 'anthropic.claude-opus-5-5',
  callTool: async (request) => {
    requests.push(request as AiToolRequest<unknown>);
    const picture = Buffer.from(request.images![0]!.data, 'base64').toString();
    const answer = readings.get(picture);
    if (answer instanceof Error) throw answer;
    return { data: (answer ?? reading()) as never, usage: { inputTokens: 1_000, outputTokens: 200, requests: 1 } };
  },
};

/** A "photo" in the folder: its bytes decide what the model reads (the converter copies it as-is). */
const drop = (name: string, picture = name, answer?: unknown) => {
  writeFileSync(join(receiptsInbox.dir, name), picture);
  if (answer !== undefined) readings.set(picture, answer);
};
const call = (path: string, init?: RequestInit) => backend.app.fetch(new Request(`http://localhost${path}`, init));
const post = (path: string, body?: unknown) =>
  call(path, { method: 'POST', ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
const check = async () => (await (await post('/api/receipts/scan')).json()) as ReceiptsOverview;

beforeEach(async () => {
  await resetTestBackend();
  backend = await getTestBackend();
  requests.length = 0;
  readings.clear();
  fakeAi.client = model;
  checking = await backend.repos.createAccount({ name: 'Checking', startingBalanceCents: 300_000, startingBalanceDate: '2026-09-01', createdAt: '' });
});

afterEach(() => chmodSync(receiptsInbox.dir, 0o755));

describe('reading receipts from the folder', () => {
  test('a new picture is converted, read once, and matched to its charge', async () => {
    const charge = await backend.repos.createTransaction({ accountId: checking, date: '2026-09-12', description: 'FABRIKAM MARKET #55', amountCents: -4_217, source: 'simplefin', createdAt: '' });
    drop('IMG_0001.HEIC');
    const { receipts, status } = await check();
    expect(status).toMatchObject({ folder: expect.any(String), readable: true, waiting: 0, aiConfigured: true });
    expect(receipts).toEqual([
      expect.objectContaining<Partial<Receipt>>({
        sourceFile: 'IMG_0001.HEIC',
        status: 'read',
        merchant: 'Fabrikam Market',
        date: '2026-09-10',
        totalCents: 4_217,
        taxCents: 267,
        items: [
          { description: 'Whole milk', quantity: 2, amountCents: 798, category: 'Groceries' },
          { description: 'Paper towels', quantity: 1, amountCents: 3_152, category: 'Home & Garden' },
        ],
        transaction: expect.objectContaining({ id: charge, matchSource: 'auto', amountCents: -4_217 }),
        modelName: 'Claude Opus 5.5',
      }),
    ]);
    // Converted to a JPEG by macOS's image tool, at most 2000 pixels on the long side.
    expect(receiptsInbox.commands.map((command) => command.command)).toEqual(['sips']);
    expect(receiptsInbox.commands[0]!.args).toEqual(expect.arrayContaining(['format', 'jpeg', '-Z', '2000']));
    // Checked again: nothing new, nothing read.
    await check();
    expect(requests).toHaveLength(1);
  });

  test('the same picture under another name is not read again', async () => {
    drop('receipt.jpg', 'same bytes');
    await check();
    drop('receipt copy.jpg', 'same bytes');
    const { receipts } = await check();
    expect(requests).toHaveLength(1);
    expect(receipts.map((receipt) => receipt.sourceFile)).toEqual(['receipt copy.jpg']);
  });

  test(`at most ${MAX_READS_PER_CHECK} are read per check; the rest wait for the next`, async () => {
    for (let i = 0; i < MAX_READS_PER_CHECK + 2; i += 1) drop(`r${i}.jpg`);
    expect((await check()).status.waiting).toBe(2);
    expect(requests).toHaveLength(MAX_READS_PER_CHECK);
    expect((await check()).status.waiting).toBe(0);
    expect(requests).toHaveLength(MAX_READS_PER_CHECK + 2);
  });

  test('what the model is told, and what it is shown', async () => {
    drop('r.jpg');
    await check();
    const [request] = requests;
    expect(request!.images).toEqual([{ mediaType: 'image/jpeg', data: Buffer.from('r.jpg').toString('base64') }]);
    expect(request!.system).toMatch(/Never copy card numbers, account or member\/loyalty numbers, names, addresses, phone numbers/);
  });

  test('long digit runs are masked even if the model copies them; a future date is a misread', async () => {
    drop('r.jpg', 'r.jpg', reading({ merchant: 'Fabrikam 000123456789', date: '2099-01-01', items: [{ description: 'Card 4111111111111111', quantity: null, amount: '5.00', category: 'Yachts' }] }));
    const [receipt] = (await check()).receipts;
    expect(receipt).toMatchObject({ merchant: 'Fabrikam ############', items: [{ description: 'Card ################', amountCents: 500, category: 'Other' }] });
    expect(receipt!.date).toBeUndefined();
  });

  test('a picture that is not a receipt is set aside', async () => {
    drop('cat.jpg', 'cat.jpg', reading({ is_receipt: false, merchant: null, total: null, items: [] }));
    expect((await check()).receipts[0]).toMatchObject({ status: 'not-a-receipt' });
  });

  test('a failed reading says so safely, and Retry reads it again', async () => {
    drop('r.jpg', 'r.jpg', new Error('connect ETIMEDOUT with secret token'));
    const [failed] = (await check()).receipts;
    expect(failed).toMatchObject({ status: 'error', error: 'The receipt could not be read. Try Retry.' });
    readings.set('r.jpg', reading());
    const retried = (await (await post(`/api/receipts/${failed!.id}/retry`)).json()) as Receipt;
    expect(retried).toMatchObject({ status: 'read', totalCents: 4_217 });
    expect(requests).toHaveLength(2);
  });
});

describe('the folder itself', () => {
  test('missing, but iCloud Drive can be read: the folder is made, ready for the phone', async () => {
    rmSync(receiptsInbox.dir, { recursive: true, force: true });
    const { status } = await check();
    expect(status).toMatchObject({ readable: true });
    expect(status.problem).toBeUndefined();
    expect(existsSync(receiptsInbox.dir)).toBe(true);
  });

  // Windows has no way to make a folder unreadable by its mode — and reading a receipts folder is Mac-only (sips) anyway.
  test.skipIf(process.platform === 'win32')('REGRESSION: macOS hiding the folder (its parent unreadable) is reported as a permission problem, not "no folder"', async () => {
    // What macOS privacy protection looks like from inside: iCloud Drive can't be listed, and anything in it "doesn't exist".
    rmSync(receiptsInbox.dir, { recursive: true, force: true });
    const parent = join(receiptsInbox.dir, '..');
    chmodSync(parent, 0o100);
    try {
      const { status } = await check();
      expect(status).toMatchObject({ readable: false, problem: expect.stringContaining('Full Disk Access') });
    } finally {
      chmodSync(parent, 0o755);
      mkdirSync(receiptsInbox.dir, { recursive: true });
    }
  });

  test.skipIf(process.platform === 'win32')('not allowed: says how to allow it', async () => {
    chmodSync(receiptsInbox.dir, 0o000);
    const { status } = await check();
    expect(status).toMatchObject({ readable: false, problem: expect.stringContaining('Full Disk Access') });
  });

  test('a file iCloud has not downloaded yet is asked for, and waits', async () => {
    writeFileSync(join(receiptsInbox.dir, '.IMG_0002.HEIC.icloud'), 'placeholder');
    const { status } = await check();
    expect(status.waiting).toBe(1);
    expect(receiptsInbox.commands).toEqual([{ command: 'brctl', args: ['download', join(receiptsInbox.dir, 'IMG_0002.HEIC')] }]);
    expect(requests).toEqual([]);
  });

  test('only pictures and PDFs, never hidden files or other things', async () => {
    writeFileSync(join(receiptsInbox.dir, 'notes.txt'), 'x');
    writeFileSync(join(receiptsInbox.dir, '.DS_Store'), 'x');
    drop('scan.pdf');
    expect((await check()).receipts.map((receipt) => receipt.sourceFile)).toEqual(['scan.pdf']);
  });
});

describe('after reading', () => {
  test('linked by hand to another charge, or to none; one receipt per charge', async () => {
    const other = await backend.repos.createTransaction({ accountId: checking, date: '2026-09-15', description: 'NORTHWIND', amountCents: -4_300, source: 'simplefin', createdAt: '' });
    drop('a.jpg');
    drop('b.jpg');
    const [first, second] = (await check()).receipts;
    const candidates = (await (await call(`/api/receipts/${first!.id}/candidates`)).json()) as { candidates: { id: number }[] };
    expect(candidates.candidates.map((candidate) => candidate.id)).toContain(other);

    expect(await (await post(`/api/receipts/${first!.id}/link`, { transactionId: other })).json()).toMatchObject({ transaction: { id: other, matchSource: 'user' } });
    expect((await post(`/api/receipts/${second!.id}/link`, { transactionId: other })).status).toBe(409);
    expect(await (await post(`/api/receipts/${first!.id}/link`, { transactionId: null })).json()).not.toHaveProperty('transaction');
  });

  test('its picture can be shown; hidden, it leaves the list and is never read again', async () => {
    drop('r.jpg', 'jpeg bytes');
    const [receipt] = (await check()).receipts;
    const image = await call(`/api/receipts/${receipt!.id}/image`);
    expect(image.headers.get('content-type')).toBe('image/jpeg');
    expect(Buffer.from(await image.arrayBuffer()).toString()).toBe('jpeg bytes');

    await post(`/api/receipts/${receipt!.id}/hide`);
    // Touched again in the folder: known by its content, so still not read.
    utimesSync(join(receiptsInbox.dir, 'r.jpg'), new Date(), new Date(Date.now() + 60_000));
    expect((await check()).receipts).toEqual([]);
    expect(requests).toHaveLength(1);
  });

  test('read with the user’s receipt instructions (Settings › AI › Prompts); the privacy rules are added regardless', async () => {
    await backend.repos.saveAiPrompts({ receipt: 'Name each item the way it says on the shelf.' });
    drop('receipt.jpg');
    await check();
    expect(requests[0]!.system).toBe(systemPrompt('receipt', 'Name each item the way it says on the shelf.'));
    expect(requests[0]!.system).toContain('Never copy card numbers');
  });

  test('REGRESSION: card, account and phone numbers are masked in code too, whatever the model copied', async () => {
    drop('receipt.jpg', 'receipt', reading({
      merchant: 'Fabrikam Market (555) 123-4567',
      items: [
        { description: 'VISA ****1234', quantity: null, amount: '1.00', category: 'Groceries' },
        { description: 'Card 4111 1111 1111 1111', quantity: null, amount: '1.00', category: 'Groceries' },
        { description: 'Member # 98765 rewards', quantity: null, amount: '1.00', category: 'Groceries' },
        { description: 'Call 555.123.4567 for returns', quantity: null, amount: '1.00', category: 'Groceries' },
        { description: 'Whole milk 2 gal', quantity: 1, amount: '7.98', category: 'Groceries' },
      ],
    }));
    const [receipt] = (await check()).receipts;
    expect(receipt!.merchant).toBe('Fabrikam Market (###) ###-####');
    expect(receipt!.items.map((item) => item.description)).toEqual([
      'VISA ****####',
      'Card #### #### #### ####',
      'Member # ##### rewards',
      'Call ###.###.#### for returns',
      'Whole milk 2 gal',
    ]);
  });

  test('without an AI service the picture is kept, and says where to connect one', async () => {
    fakeAi.client = null;
    drop('r.jpg');
    expect((await check()).receipts[0]).toMatchObject({ status: 'error', error: expect.stringContaining('Settings › AI') });
  });
});
