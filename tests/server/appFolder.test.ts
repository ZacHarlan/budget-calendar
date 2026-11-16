import { mkdirSync, mkdtempSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { appFolder, appPaths, prepareAppFolder, resolveAppHome } from '../../server/appFolder';
import { readEnvFile, updateEnvFile } from '../../server/envFile';
import { receiptFolderFor } from '../../server/receipts/receiptFolder';

describe('the per-user folder', () => {
  test('where each system expects it', () => {
    expect(appFolder({ platform: 'darwin', home: '/Users/pat', env: {} })).toBe('/Users/pat/Library/Application Support/Budget Calendar');
    expect(appFolder({ platform: 'win32', home: 'C:\\Users\\Pat', env: { APPDATA: 'C:\\Users\\Pat\\AppData\\Roaming' } })).toBe('C:\\Users\\Pat\\AppData\\Roaming\\Budget Calendar');
    // APPDATA missing (an odd shell): its usual place under the home folder.
    expect(appFolder({ platform: 'win32', home: 'C:\\Users\\Pat', env: {} })).toBe('C:\\Users\\Pat\\AppData\\Roaming\\Budget Calendar');
    expect(appFolder({ platform: 'linux', home: '/home/pat', env: {} })).toBe('/home/pat/.local/share/budget-calendar');
    expect(appFolder({ platform: 'linux', home: '/home/pat', env: { XDG_DATA_HOME: '/data/pat' } })).toBe('/data/pat/budget-calendar');
    // Within the folder, this computer's own path rules (the tests run on Windows too).
    const folder = join(tmpdir(), 'Budget Calendar');
    expect(appPaths(folder)).toEqual({ envPath: join(folder, '.env'), dataDir: join(folder, 'data'), logsDir: join(folder, 'logs'), backupsDir: join(folder, 'backups') });
  });

  test('BUDGET_HOME names another folder; a developer’s set-up checkout uses its own .env; anything else, the per-user folder', () => {
    const mac = { platform: 'darwin' as const, home: '/Users/pat', env: {} };
    const checkout = mkdtempSync(join(tmpdir(), 'budget-checkout-'));
    writeFileSync(join(checkout, 'package.json'), JSON.stringify({ name: 'budget-calendar' }));
    // Not set up yet (no .env): the per-user folder.
    expect(resolveAppHome(checkout, mac)).toEqual({ folder: '/Users/pat/Library/Application Support/Budget Calendar', source: 'user' });
    writeFileSync(join(checkout, '.env'), '');
    expect(resolveAppHome(checkout, mac)).toEqual({ folder: checkout, source: 'checkout' });
    // Some other project's .env is not ours.
    const other = mkdtempSync(join(tmpdir(), 'other-project-'));
    writeFileSync(join(other, 'package.json'), JSON.stringify({ name: 'something-else' }));
    writeFileSync(join(other, '.env'), '');
    expect(resolveAppHome(other, mac).source).toBe('user');
    // An absolute folder for this computer (on Windows, a "/Volumes/…" path would gain a drive letter).
    const usb = join(tmpdir(), 'USB', 'budget');
    expect(resolveAppHome(checkout, { ...mac, env: { BUDGET_HOME: usb } })).toEqual({ folder: usb, source: 'BUDGET_HOME' });
  });

  test('the first run makes the folder and a private .env; a later run never touches an existing one', () => {
    const folder = join(mkdtempSync(join(tmpdir(), 'budget-home-')), 'Budget Calendar');
    const envPath = prepareAppFolder(folder);
    expect(envPath).toBe(join(folder, '.env'));
    expect(readFileSync(envPath, 'utf8')).toMatch(/^# Budget Calendar's settings and keys/);
    if (process.platform !== 'win32') expect(statSync(envPath).mode & 0o777).toBe(0o600);
    writeFileSync(envPath, 'ANTHROPIC_API_KEY=sk-ant-kept\n');
    prepareAppFolder(folder);
    expect(readFileSync(envPath, 'utf8')).toBe('ANTHROPIC_API_KEY=sk-ant-kept\n');
  });
});

describe('Windows', () => {
  const envAt = () => {
    const dir = mkdtempSync(join(tmpdir(), 'budget-win-'));
    mkdirSync(dir, { recursive: true });
    return join(dir, '.env');
  };
  const refusal = (code: string) => Object.assign(new Error(`${code}: operation not permitted, rename`), { code });

  test('REGRESSION: a .env write survives antivirus briefly holding the file (the rename is tried again)', () => {
    const envPath = envAt();
    let refused = 0;
    updateEnvFile(envPath, { OPENAI_API_KEY: 'sk-test-0123456789' }, (from, to) => {
      if (refused < 2) {
        refused += 1;
        throw refusal('EPERM');
      }
      renameSync(from, to);
    });
    expect(refused).toBe(2);
    expect(readEnvFile(envPath)).toBe('OPENAI_API_KEY=sk-test-0123456789\n');
  });

  test('…but not forever, and a real failure is not retried', () => {
    const envPath = envAt();
    let tries = 0;
    expect(() =>
      updateEnvFile(envPath, { A: '1' }, () => {
        tries += 1;
        throw refusal('EBUSY');
      }),
    ).toThrow(/EBUSY/);
    expect(tries).toBe(8);
    tries = 0;
    expect(() =>
      updateEnvFile(envPath, { A: '1' }, () => {
        tries += 1;
        throw refusal('ENOSPC');
      }),
    ).toThrow(/ENOSPC/);
    expect(tries).toBe(1);
  });

  test('without macOS’s picture tool, the receipts folder says so and never runs a tool', async () => {
    for (const where of [{ platform: 'win32' as const }, { platform: 'darwin' as const, hasTool: () => false }]) {
      const folder = receiptFolderFor('C:\\Users\\Pat\\Receipts', where);
      expect(await folder.list()).toEqual({ readable: false, problem: expect.stringMatching(/needs a Mac/) });
      await expect(folder.toJpeg({ name: 'a.jpg', path: 'a.jpg', size: 1, mtimeMs: 0 })).rejects.toThrow(/needs a Mac/);
    }
    // On a Mac with it, the real folder.
    expect(receiptFolderFor(join(tmpdir(), 'Receipts'), { platform: 'darwin', hasTool: () => true }).label).not.toBe('a receipts folder');
  });
});
