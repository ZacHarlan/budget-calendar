import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, test } from 'vitest';
import type { AiClient } from '../../server/ai/client';
import type { ReceiptsOverview } from '../../src/types';
import { fakeAi, getDemoBackend, getTestBackend, receiptsInbox, resetTestBackend, type TestBackend } from '../support/backend';

/** A "JPEG": the JPEG signature, then bytes that say which picture it is. */
const jpeg = (label: string, size = 0) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...Buffer.from(label), ...new Uint8Array(size)]);

let backend: TestBackend;
let reads = 0;
const model: AiClient = {
  model: 'anthropic.claude-opus-5-5',
  callTool: async () => {
    reads += 1;
    return {
      data: {
        is_receipt: true,
        merchant: 'Fabrikam Market',
        date: '2026-10-10',
        total: '12.50',
        subtotal: '12.50',
        tax: null,
        tip: null,
        items: [{ description: 'Paid with VISA ****4321', quantity: null, amount: '12.50', category: 'Groceries' }],
        confidence: 0.9,
      } as never,
      usage: { inputTokens: 10, outputTokens: 5, requests: 1 },
    };
  },
};

const upload = async (pictures: { name: string; bytes: Uint8Array; hash?: string }[], app = backend.app) => {
  const sent = pictures.map((picture) => ({ name: picture.name, jpeg: Buffer.from(picture.bytes).toString('base64'), ...(picture.hash && { hash: picture.hash }) }));
  const response = await app.fetch(
    new Request('http://localhost/api/receipts/upload', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pictures: sent }) }),
  );
  return { status: response.status, body: (await response.json()) as { added?: number; known?: number; message?: string; overview?: ReceiptsOverview } };
};
const overview = async () => (await (await backend.app.fetch(new Request('http://localhost/api/receipts'))).json()) as ReceiptsOverview;

beforeEach(async () => {
  await resetTestBackend();
  backend = await getTestBackend();
  fakeAi.client = model;
  reads = 0;
});

describe('Receipts › Add receipts', () => {
  test('a picture is stored and read once; the same picture again is recognised and not read (or paid for) twice', async () => {
    const first = await upload([{ name: 'lunch.jpg', bytes: jpeg('lunch') }]);
    expect(first).toMatchObject({ status: 200, body: { added: 1, known: 0 } });
    await backend.receipts.whenIdle();
    expect(reads).toBe(1);
    const [receipt] = (await overview()).receipts;
    expect(receipt).toMatchObject({ status: 'read', merchant: 'Fabrikam Market', totalCents: 1_250 });
    // Card numbers are masked in code, whatever the model copied.
    expect(receipt!.items[0]!.description).toBe('Paid with VISA ****####');

    expect((await upload([{ name: 'lunch again.jpg', bytes: jpeg('lunch') }])).body).toMatchObject({ added: 0, known: 1 });
    await backend.receipts.whenIdle();
    expect(reads).toBe(1);
  });

  test('a picture also saved to the receipts folder is read once: the page sends the original’s fingerprint', async () => {
    const original = Buffer.from('an iPhone HEIC, before the page made it a JPEG');
    await upload([{ name: 'IMG_0042.jpg', bytes: jpeg('converted'), hash: createHash('sha256').update(original).digest('hex') }]);
    await backend.receipts.whenIdle();
    writeFileSync(join(receiptsInbox.dir, 'IMG_0042.HEIC'), original);
    await backend.receipts.scan();
    expect(reads).toBe(1);
    expect((await overview()).receipts).toHaveLength(1);
  });

  test('not a picture, too big, or too many: refused plainly, and nothing stored or read', async () => {
    expect(await upload([{ name: 'notes.txt', bytes: Buffer.from('just text') }])).toMatchObject({ status: 400, body: { message: "notes.txt isn't a picture the app can read." } });
    expect(await upload([{ name: 'huge.jpg', bytes: jpeg('huge', 8 * 1024 * 1024) }])).toMatchObject({ status: 413, body: { message: 'huge.jpg is too big for a receipt picture.' } });
    const many = Array.from({ length: 21 }, (_, i) => ({ name: `r${i}.jpg`, bytes: jpeg(`r${i}`) }));
    expect(await upload(many)).toMatchObject({ status: 400, body: { message: 'At most 20 pictures at a time.' } });
    expect((await upload(many.slice(0, 20))).body).toMatchObject({ added: 20 });
    await backend.receipts.whenIdle();
    expect(reads).toBe(20);
  });

  test('the demo takes no uploads', async () => {
    expect((await upload([{ name: 'a.jpg', bytes: jpeg('a') }], (await getDemoBackend()).app)).status).toBe(403);
  });

  test('the folder is Settings › Receipts’ when set (on a Mac)', async () => {
    const elsewhere = mkdtempSync(join(tmpdir(), 'receipts-elsewhere-'));
    writeFileSync(join(elsewhere, 'kept.jpg'), 'a receipt kept elsewhere');
    await backend.repos.saveSettings({ ...(await backend.repos.getSettings()), receiptsFolder: elsewhere });
    await backend.receipts.scan();
    const seen = await overview();
    expect(seen.status).toMatchObject({ folderAvailable: true, folderPath: elsewhere });
    expect(seen.receipts.map((receipt) => receipt.sourceFile)).toEqual(['kept.jpg']);
  });
});
