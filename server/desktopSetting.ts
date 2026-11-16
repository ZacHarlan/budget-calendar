import type { Queryable } from './db/client';

/**
 * The desktop app's "open at login" choice, in its own `settings` row
 * ('desktop') — never in the app settings object, which Settings' Save and
 * the header's account filter write whole from a copy loaded earlier (they
 * would undo a choice made since). Default on.
 */
const KEY = 'desktop';

export async function openAtLogin(db: Queryable): Promise<boolean> {
  const { rows } = await db.query<{ value: { openAtLogin?: boolean } }>('SELECT value FROM settings WHERE key = $1', [KEY]);
  return rows[0]?.value.openAtLogin ?? true;
}

export async function saveOpenAtLogin(db: Queryable, on: boolean): Promise<void> {
  await db.query(`INSERT INTO settings (key, value) VALUES ($1, $2::text::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [KEY, JSON.stringify({ openAtLogin: on })]);
}
