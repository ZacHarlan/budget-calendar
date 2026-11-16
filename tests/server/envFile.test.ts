import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { parseEnv, updateEnvFile, upsertEnvValue } from '../../server/envFile';

describe('.env parsing and rewriting', () => {
  test('parses keys, ignores comments, strips quotes', () => {
    expect(parseEnv('# c\nA=1\nexport B="two"\n\nC=\n')).toEqual({ A: '1', B: 'two', C: '' });
  });

  test('upsert replaces in place, keeps comments, appends when missing, and never interprets "$"', () => {
    expect(upsertEnvValue('# keep\nA=old\nB=2\n', 'A', 'x$&y')).toBe('# keep\nA=x$&y\nB=2\n');
    expect(upsertEnvValue('B=2', 'A', '1')).toBe('B=2\nA=1\n');
  });
});

describe('.env writes', () => {
  test('always owner-only, even when a stale temp file from a crash is lying around', () => {
    const envPath = join(mkdtempSync(join(tmpdir(), 'budget-env-')), '.env');
    writeFileSync(envPath, 'A=1\n', { mode: 0o600 });
    writeFileSync(`${envPath}.tmp`, 'left over', { mode: 0o644 });
    updateEnvFile(envPath, { GMAIL_REFRESH_TOKEN: 'secret' });
    // Windows has no owner-only mode: the per-user folder keeps it private there.
    if (process.platform !== 'win32') expect(statSync(envPath).mode & 0o777).toBe(0o600);
    expect(readFileSync(envPath, 'utf8')).toBe('A=1\nGMAIL_REFRESH_TOKEN=secret\n');
  });
});
