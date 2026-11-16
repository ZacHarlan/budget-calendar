import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { decodeHeic, isHeic, PictureError, prepareReceiptPictures } from '../receiptPictures';

/** An invented 32×16 picture, red on the left and blue on the right, saved as HEIC by macOS (tests/fixtures). */
const HEIC = new Uint8Array(readFileSync(new URL('../../../tests/fixtures/two-blocks.heic', import.meta.url)));

describe('receipt pictures, made ready in the page', () => {
  test('an iPhone’s HEIC is decoded by the built-in decoder (Windows browsers can’t open it)', async () => {
    const picture = await decodeHeic(HEIC);
    expect([picture.width, picture.height]).toEqual([32, 16]);
    const pixel = (x: number, y: number) => Array.from(picture.data.slice((y * 32 + x) * 4, (y * 32 + x) * 4 + 4));
    const [red, blue] = [pixel(2, 8), pixel(29, 8)];
    expect(red[0]).toBeGreaterThan(240);
    expect(red[2]).toBeLessThan(15);
    expect(blue[2]).toBeGreaterThan(240);
    expect(blue[0]).toBeLessThan(15);
    await expect(decodeHeic(new Uint8Array([1, 2, 3]))).rejects.toThrow();
  });

  test('HEIC is recognised by type or by name (Windows often gives no type)', () => {
    expect(isHeic({ name: 'IMG_0001.HEIC', type: '' })).toBe(true);
    expect(isHeic({ name: 'receipt', type: 'image/heif' })).toBe(true);
    expect(isHeic({ name: 'receipt.jpg', type: 'image/jpeg' })).toBe(false);
  });

  test('at most 20 at a time; a file that can’t be made ready is said, and the rest still go; the original’s fingerprint goes with each', async () => {
    const files = Array.from({ length: 23 }, (_, i) => new File([`receipt ${i}`], i === 1 ? 'statement.pdf' : `receipt-${i}.png`, { type: i === 1 ? 'application/pdf' : 'image/png' }));
    const convert = async (file: File) => {
      if (file.name.endsWith('.pdf')) throw new PictureError(`${file.name}: a PDF can't be added here.`);
      return new Blob(['jpeg'], { type: 'image/jpeg' });
    };
    const { ready, problems, leftOut } = await prepareReceiptPictures(files, convert);
    expect(ready).toHaveLength(19);
    expect(problems).toEqual(["statement.pdf: a PDF can't be added here."]);
    expect(leftOut).toBe(3);
    expect(ready[0]).toMatchObject({ name: 'receipt-0.jpg', hash: createHash('sha256').update('receipt 0').digest('hex') });
  });
});
