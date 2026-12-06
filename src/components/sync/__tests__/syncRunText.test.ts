import { describe, expect, test } from 'vitest';
import { lastSyncText } from '../syncRunText';

describe('lastSyncText — the last bank sync in plain words', () => {
  const at = '2026-03-04T15:00:00.000Z';
  const when = new Date(at).toLocaleString();

  test('says how many new transactions, and whether it ran by itself', () => {
    expect(lastSyncText({ startedAt: at, trigger: 'scheduled', status: 'ok', imported: 3 })).toBe(`Last automatic sync: ${when} — 3 new transactions`);
    expect(lastSyncText({ startedAt: at, trigger: 'manual', status: 'ok', imported: 1 })).toBe(`Last sync: ${when} — 1 new transaction`);
  });

  test('never shows the raw status codes', () => {
    expect(lastSyncText({ startedAt: at, trigger: 'manual', status: 'running', imported: 0 })).toMatch(/still running$/);
    const failed = lastSyncText({ startedAt: at, trigger: 'scheduled', status: 'error', imported: 0 });
    expect(failed).toMatch(/didn’t finish$/);
    expect(failed).not.toMatch(/\b(error|scheduled|manual)\b/);
  });
});
