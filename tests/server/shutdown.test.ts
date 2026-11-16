import { describe, expect, test } from 'vitest';
import { drain } from '../../server/shutdown';

describe('drain (shutdown)', () => {
  test('waits for background work that finishes in time', async () => {
    let stored = false;
    const work = new Promise<void>((resolve) => setTimeout(() => ((stored = true), resolve()), 20));
    expect(await drain([work], 1_000)).toBe(true);
    expect(stored).toBe(true);
  });

  test('gives up after the grace period rather than hanging', async () => {
    const started = Date.now();
    expect(await drain([new Promise(() => undefined)], 50)).toBe(false);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  test('a failure in the background work does not block shutdown', async () => {
    expect(await drain([Promise.reject(new Error('model down'))], 1_000)).toBe(true);
  });
});
