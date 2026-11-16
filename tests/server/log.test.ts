import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { captureConsole, createFileLog, LOG_FILE, scrub } from '../../server/log';

const dirs: string[] = [];
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), 'bc-log-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('the server’s log', () => {
  test('rotates at its size limit, keeping a set number of older files', () => {
    const dir = fresh();
    const log = createFileLog({ dir: join(dir, 'logs'), maxBytes: 300, keep: 2 });
    for (let i = 0; i < 40; i += 1) log.write('info', `line ${i} ${'x'.repeat(20)}`);
    expect(readdirSync(join(dir, 'logs')).sort()).toEqual([LOG_FILE, `${LOG_FILE}.1`, `${LOG_FILE}.2`]);
    for (const name of readdirSync(join(dir, 'logs'))) expect(statSync(join(dir, 'logs', name)).size).toBeLessThanOrEqual(300);
    // The newest line is in the current file; the oldest are gone.
    expect(readFileSync(log.file, 'utf8')).toContain('line 39');
    expect(readdirSync(join(dir, 'logs')).map((name) => readFileSync(join(dir, 'logs', name), 'utf8')).join('')).not.toContain('line 0 ');
  });

  test('REGRESSION: a rotation that fails (Windows: the file held open by another program) keeps writing — and keeps the older files', () => {
    const dir = fresh();
    let refuse = false;
    const log = createFileLog({
      dir,
      maxBytes: 200,
      keep: 2,
      rename: (from, to) => {
        if (refuse) throw Object.assign(new Error('EBUSY: resource busy or locked, rename'), { code: 'EBUSY' });
        renameSync(from, to);
      },
    });
    for (let i = 0; i < 12; i += 1) log.write('info', `before ${i} ${'x'.repeat(20)}`);
    const older = readdirSync(dir).sort();
    expect(older).toEqual([LOG_FILE, `${LOG_FILE}.1`, `${LOG_FILE}.2`]);
    const kept = older.map((name) => readFileSync(join(dir, name), 'utf8')).join('');
    refuse = true;
    for (let i = 0; i < 6; i += 1) log.write('error', `while held ${i}`);
    expect(readdirSync(dir).sort()).toEqual(older);
    expect(readFileSync(log.file, 'utf8')).toContain('while held 5');
    // Nothing older was lost.
    for (const line of kept.split('\n').filter(Boolean)) expect(readdirSync(dir).map((name) => readFileSync(join(dir, name), 'utf8')).join('')).toContain(line);
  });

  test('never throws, even where it can’t write', () => {
    const dir = fresh();
    writeFileSync(join(dir, 'not-a-folder'), 'a file');
    const log = createFileLog({ dir: join(dir, 'not-a-folder') });
    expect(() => log.write('error', 'still fine')).not.toThrow();
    expect(log.recentProblems()).toEqual([]);
  });

  test('recent problems: warnings and errors only, their first line, newest last, across a rotation — scrubbed', () => {
    const dir = fresh();
    let tick = 0;
    const log = createFileLog({ dir, maxBytes: 400, now: () => new Date(Date.UTC(2026, 9, 17, 12, 0, tick++)) });
    log.write('info', 'listening');
    log.write('error', 'sync failed for "Northwind Card (7390)": balance $1,234.56\n    at stack line');
    for (let i = 0; i < 6; i += 1) log.write('warn', `[ai] refused: HTTP 529 attempt ${i}`);
    log.write('error', 'last one');
    expect(existsSync(join(dir, `${LOG_FILE}.1`))).toBe(true);
    const problems = log.recentProblems(3);
    expect(problems.map((problem) => problem.text)).toEqual(['[ai] refused: HTTP 529 attempt 4', '[ai] refused: HTTP 529 attempt 5', 'last one']);
    expect(problems.at(-1)!.at).toBe('2026-10-17T12:00:08.000Z');
    const all = log.recentProblems(50).map((problem) => problem.text).join('\n');
    expect(all).not.toMatch(/listening|stack line|Northwind|7390|1,234/);
  });

  test('what it prints goes to the file too (and is still printed); stopping puts the console back', () => {
    const dir = fresh();
    const log = createFileLog({ dir });
    const print = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stop = captureConsole(log);
    console.error('[api] something %s', 'broke');
    console.warn('[gmail] careful');
    stop();
    console.error('after');
    expect(print).toHaveBeenCalledWith('[api] something %s', 'broke');
    const text = readFileSync(log.file, 'utf8');
    expect(text).toMatch(/ERROR \[api\] something broke\n/);
    expect(text).toMatch(/WARN \[gmail\] careful\n/);
    expect(text).not.toContain('after');
    print.mockRestore();
  });
});

test('scrub: no keys, credentials, addresses, amounts, account numbers, quoted names or home folders — short numbers and dates stay', () => {
  const text = scrub(
    [
      'key sk-ant-api03-AbCdEfGhIjKlMnOp and token AbCdEfGhIjKlMnOpQrStUvWxYz012345',
      'url https://user123:pa55word@bridge.example/simplefin',
      'mail pat@example.com',
      'spent $1,234.56 and 89.10',
      'account 123456789 card (7390)',
      'payee "COSTCO WHSE #5512" name ‘x’',
      'at /Users/someone/Library/x and C:\\Users\\someone\\AppData',
      'HTTP 529 on 2026-10-17',
    ].join(' | '),
  );
  for (const gone of ['sk-ant', 'AbCdEfGh', 'pa55word', 'user123', 'pat@example.com', '1,234.56', '89.10', '123456789', '7390', 'COSTCO', 'someone']) expect(text).not.toContain(gone);
  // REGRESSION (each on its own — a long line is cut at 240 characters): an AWS key id, a Gmail app password, a spaced Windows profile folder.
  expect(scrub('aws AKIAIOSFODNN7EXAMPLE refused')).not.toContain('AKIAIOSFODNN7EXAMPLE');
  expect(scrub('gmail abcd efgh ijkl mnop refused')).not.toContain('abcd efgh');
  expect(scrub('at C:\\Users\\Jane Doe\\AppData\\Roaming')).not.toMatch(/Jane|Doe/);
  expect(scrub('at /Users/Jane Doe/Library/x')).not.toMatch(/Jane|Doe/);
  expect(text).toContain('HTTP 529 on 2026-10-17');
  expect(text).toContain('https://…@bridge.example/simplefin');
});
