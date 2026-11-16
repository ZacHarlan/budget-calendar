import { beforeEach, describe, expect, test } from 'vitest';
import { getTestBackend, resetTestBackend } from '../support/backend';

beforeEach(resetTestBackend);

async function call(path: string, json?: unknown) {
  const { app } = await getTestBackend();
  const response = await app.fetch(
    new Request(`http://localhost${path}`, json === undefined ? {} : { method: 'POST', body: JSON.stringify(json), headers: { 'Content-Type': 'application/json' } }),
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe('AI API', () => {
  test('status reports whether the AI service has a key, never the key', async () => {
    const { status, body } = await call('/api/ai/status');
    expect(status).toBe(200);
    expect(body).toMatchObject({ configured: false, model: 'anthropic.claude-opus-5', region: 'us-east-1' });
    expect(body.categories).toContain('Healthcare');
    expect(JSON.stringify(body)).not.toMatch(/token|secret|ABSK/i);
  });

  test('starting a report without a token explains exactly what to add', async () => {
    const { status, body } = await call('/api/ai/reports', { periodStart: '2026-06-01', periodEnd: '2026-06-30' });
    expect(status).toBe(400);
    expect(body).toMatchObject({ code: 'not-configured', message: expect.stringContaining('Settings › AI') });
  });

  test('rejects bad periods before doing anything', async () => {
    expect((await call('/api/ai/reports', { periodStart: '2026-07-01', periodEnd: '2026-06-01' })).status).toBe(400);
    expect((await call('/api/ai/reports', { periodStart: 'last month', periodEnd: '2026-06-01' })).status).toBe(400);
  });

  test('summary returns live figures for a period and validates it', async () => {
    const { status, body } = await call('/api/ai/summary?periodStart=2026-06-01&periodEnd=2026-06-30');
    expect(status).toBe(200);
    expect(body).toMatchObject({ periodStart: '2026-06-01', periodEnd: '2026-06-30', transactionCount: 0, spendingCents: 0 });
    expect((await call('/api/ai/summary')).status).toBe(400);
    expect((await call('/api/ai/summary?periodStart=2026-07-01&periodEnd=2026-06-01')).status).toBe(400);
  });

  test('corrections are validated and a missing transaction is a 404, not a 500', async () => {
    expect((await call('/api/ai/corrections', { transactionId: 1, merchant: '   ', category: 'Healthcare' })).status).toBe(400);
    expect((await call('/api/ai/corrections', { transactionId: 'one', merchant: 'X', category: 'Healthcare' })).status).toBe(400);
    expect((await call('/api/ai/corrections', { transactionId: 12_345, merchant: 'X', category: 'Healthcare' })).status).toBe(404);
  });

  test('latest is empty before any run', async () => {
    expect((await call('/api/ai/reports/latest')).body).toEqual({ latest: null, latestCompleted: null });
    expect((await call('/api/ai/reports/latest?periodStart=2026-06-01&periodEnd=2026-06-30')).body).toEqual({ latest: null, latestCompleted: null });
  });
});
