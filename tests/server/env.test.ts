import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { loadConfig } from '../../server/env';

const configWith = (lines: string) => {
  const envPath = join(mkdtempSync(join(tmpdir(), 'budget-env-')), '.env');
  writeFileSync(envPath, lines);
  return { config: loadConfig(envPath), dir: dirname(envPath) };
};

describe('server config', () => {
  test('REGRESSION: APP_URL with a trailing slash is normalised (links are built as `${appUrl}/…`)', () => {
    // "http://localhost:5173//?gmail=…" would be read as a different origin and crash the page.
    expect(configWith('APP_URL=http://localhost:5173/\n').config.appUrl).toBe('http://localhost:5173');
    expect(configWith('APP_URL=http://127.0.0.1:5173//\n').config.appUrl).toBe('http://127.0.0.1:5173');
  });

  test('APP_URL defaults to the web port in development (PORT, from init.sh), else to the server itself', () => {
    expect(configWith('PORT=5200\n').config.appUrl).toBe('http://localhost:5200');
    // Unset: startServer uses its own address (one program, one address).
    expect(configWith('').config.appUrl).toBeUndefined();
  });

  test('no database to set up: without a Postgres server named, the data lives in a folder beside .env', () => {
    const { config, dir } = configWith('');
    expect(config.databaseUrl).toBeUndefined();
    expect(config.dataDir).toBe(join(dir, 'data'));
    const relative = configWith('BUDGET_DATA_DIR=my-money\n');
    expect(relative.config.dataDir).toBe(join(relative.dir, 'my-money'));
    // An absolute folder for this computer (on Windows, "/srv/…" would gain a drive letter).
    const elsewhere = join(tmpdir(), 'srv', 'budget');
    expect(configWith(`BUDGET_DATA_DIR=${elsewhere}\n`).config.dataDir).toBe(elsewhere);
  });

  test('a Postgres server is used when one is named: DATABASE_URL, or the Docker setup’s password', () => {
    expect(configWith('DATABASE_URL=postgres://me@db.example/budget\n').config.databaseUrl).toBe('postgres://me@db.example/budget');
    expect(configWith('BUDGET_DB_PASSWORD=s3cret\nBUDGET_DB_PORT=5440\n').config.databaseUrl).toBe('postgres://budget_calendar:s3cret@127.0.0.1:5440/budget_calendar');
  });
});
