import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, test } from 'vitest';
import { knownMigrations } from '../../server/db/migrate';
import { APP_VERSION } from '../../server/version';
import { getDemoBackend, getTestBackend, resetTestBackend, TEST_ACCESS_URL, type TestBackend } from '../support/backend';

let backend: TestBackend;
const get = async (path: string, app = backend.app) => {
  const response = await app.fetch(new Request(`http://localhost${path}`));
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

// Seeded secrets and data: none of it may reach the report.
const KEY = 'sk-ant-api03-SEEDEDSECRETKEY0123456789';
const SECRETS = [KEY, 'SEEDEDSECRET', 'user:secret', 'secret@', 'pat@example.com', 'abcd efgh ijkl mnop', 'Northwind', '7390', 'COSTCO', '123.45', '12,345', '/Users/pat'];

beforeEach(async () => {
  await resetTestBackend();
  backend = await getTestBackend();
  rmSync(join(dirname(backend.envPath), 'logs'), { recursive: true, force: true });
  writeFileSync(
    backend.envPath,
    `AI_PROVIDER=anthropic\nANTHROPIC_API_KEY=${KEY}\nSIMPLEFIN_ACCESS_URL=${TEST_ACCESS_URL}\nGMAIL_ADDRESS=pat@example.com\nGMAIL_APP_PASSWORD=abcd efgh ijkl mnop\n`,
  );
  const card = await backend.repos.createAccount({ name: 'Northwind Card (7390)', kind: 'debt', startingBalanceCents: 0, startingBalanceDate: '2026-01-01', createdAt: '' });
  await backend.repos.createTransaction({ accountId: card, date: '2026-10-01', description: 'COSTCO WHSE #5512', amountCents: -1_234_500, source: 'simplefin', createdAt: '' });
  await backend.db.query(`INSERT INTO simplefin_sync_runs (trigger, status, message, started_at) VALUES ('scheduled', 'error', 'Could not import "Northwind Card (7390)": $123.45 did not match', '2026-10-17 06:00:00+00')`);
  await backend.db.query(`INSERT INTO alert_runs (run_date, trigger, status, alert_count) VALUES ('2026-10-16', 'scheduled', 'sent', 2)`);
  backend.log.write('info', 'listening on http://localhost:5180');
  backend.log.write(
    'error',
    `[api] unhandled error: Error: duplicate key value violates unique constraint "transactions_account_id_import_hash_key" Key (account_id, import_hash)=(7, ofx:A1) already exists; key ${KEY} at /Users/pat/app\n    at stack (/Users/pat/app/server.ts:1:1)`,
  );
  backend.log.write('warn', '[simplefin] accounts request refused: HTTP 503');
});

describe('Settings › About', () => {
  test('Copy diagnostics: a short report — version, system, database, what’s connected, the last sync and email, recent problems — with none of the secrets or data', async () => {
    const { status, body } = await get('/api/diagnostics');
    expect(status).toBe(200);
    const report = body.report as string;
    const lines = report.split('\n');
    expect(lines.length).toBeLessThanOrEqual(20);
    expect(lines[0]).toBe(`Budget Calendar ${APP_VERSION}`);
    expect(report).toMatch(/^System: (macOS|Windows|Linux|\w+) \(.+, \w+\) · Node \d+/m);
    const migrations = knownMigrations();
    expect(report).toContain(`Database: built in · ${migrations.length} updates applied, latest ${migrations.at(-1)!.replace('.sql', '')}`);
    expect(report).toContain('Connected: bank yes · AI yes (the Anthropic API) · email yes · Shop Local web search no');
    expect(report).toContain('Last bank sync: error, 2026-10-17 06:00 UTC — Could not import "…": [amount] did not match');
    expect(report).toContain('Last daily email: sent, 2026-10-16');
    expect(report).toContain('Recent problems (newest last):');
    expect(report).toMatch(/UTC \[api\] unhandled error: Error: duplicate key value violates unique constraint "…" Key \(account_id, import_hash\)=\(…\) already exists; key \[hidden\] at \/Users\/…\/app/);
    expect(report).toMatch(/UTC \[simplefin\] accounts request refused: HTTP 503$/m);
    expect(report).not.toContain('listening');
    expect(report).not.toContain(dirname(backend.envPath));
    for (const secret of SECRETS) expect(report).not.toContain(secret);
  });

  test('the version, the database and where the data is; the demo shows its own, and has no diagnostics', async () => {
    expect((await get('/api/about')).body).toEqual({ version: APP_VERSION, database: 'built-in', demo: false, folder: dirname(backend.envPath) });
    const demo = (await getDemoBackend()).app;
    expect((await get('/api/about', demo)).body).toEqual({ version: APP_VERSION, database: 'built-in', demo: true });
    expect((await get('/api/diagnostics', demo)).status).toBe(403);
  });

  test('nothing new: no problems, never synced or emailed', async () => {
    await resetTestBackend();
    rmSync(join(dirname(backend.envPath), 'logs'), { recursive: true, force: true });
    writeFileSync(backend.envPath, '');
    const report = (await get('/api/diagnostics')).body.report as string;
    expect(report).toContain('Connected: bank no · AI no · email no · Shop Local web search no');
    expect(report).toContain('Last bank sync: never');
    expect(report).toContain('Last daily email: never');
    expect(report).toMatch(/Recent problems \(newest last\):\n {2}none$/);
  });
});

/** Every source file of the app (not its tests). */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return name === '__tests__' ? [] : sources(full);
    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

test('no message shown in the app names its settings file, a setup script, the README or a raw HTTP code', () => {
  const FORBIDDEN = /bash init\.sh|init\.sh|(in|to|from) \.env\b|\.env first|the README|\(HTTP \$\{|HTTP \$\{response|HTTP \$\{error/;
  const offenders: string[] = [];
  for (const file of [...sources('src'), ...sources('server')]) {
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, index) => {
        const code = line.trim();
        // Comments and the log (console) are for developers.
        if (/^(\/\/|\*|\/\*)/.test(code) || /console\.(log|info|warn|error)\(/.test(code)) return;
        const strings = code.match(/'[^']*'|"[^"]*"|`[^`]*`/g) ?? [];
        if (strings.some((text) => FORBIDDEN.test(text))) offenders.push(`${file}:${index + 1}: ${code.slice(0, 120)}`);
      });
  }
  expect(offenders).toEqual([]);
});
