import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, test } from 'vitest';

const dir = new URL('../../server/migrations/', import.meta.url);
const sql = (name: string) => readFileSync(new URL(name, dir), 'utf8');

async function before008(): Promise<PGlite> {
  const db = new PGlite();
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (name >= '008') break;
    await db.exec(sql(name));
  }
  return db;
}

const alertsAfter008 = async (settings: object | null) => {
  const db = await before008();
  if (settings) await db.query(`INSERT INTO settings (key, value) VALUES ('app-settings', $1::jsonb)`, [JSON.stringify(settings)]);
  await db.exec(sql('008_alert_recipients.sql'));
  const { rows } = await db.query<{ value: { alerts?: Record<string, unknown> } }>(`SELECT value FROM settings WHERE key = 'app-settings'`);
  await db.close();
  return rows[0]?.value.alerts;
};

describe('migration 008: one recipient becomes a list', () => {
  const alerts = { enabled: true, lowBalance: true, billsDue: true, overdue: true, weekly: true, sendHour: 7 };

  test('a saved recipient carries over as the only one in the list', async () => {
    expect(await alertsAfter008({ lowBalanceThresholdCents: 0, alerts: { ...alerts, recipient: 'pat@example.com' } })).toEqual({
      ...alerts,
      recipients: ['pat@example.com'],
    });
  });

  test('an empty recipient (the connected Gmail) becomes an empty list', async () => {
    expect(await alertsAfter008({ lowBalanceThresholdCents: 0, alerts: { ...alerts, recipient: '' } })).toEqual({ ...alerts, recipients: [] });
  });

  test('settings without a recipient, without alerts, or not saved at all are left alone', async () => {
    expect(await alertsAfter008({ lowBalanceThresholdCents: 0, alerts })).toEqual(alerts);
    expect(await alertsAfter008({ lowBalanceThresholdCents: 0 })).toBeUndefined();
    expect(await alertsAfter008(null)).toBeUndefined();
  });
});
