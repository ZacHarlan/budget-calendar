import { request as httpRequest, createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { GMAIL_CALLBACK_PATH } from '../../server/app';
import { startServer } from '../../server/server';

/** Opening a database on disk and migrating it takes seconds when the whole suite runs at once. */
const SLOW = 120_000;

/** A place to run: its own .env (receipts in a temporary folder, not iCloud), data folder and built app. */
function place() {
  const dir = mkdtempSync(join(tmpdir(), 'budget-server-'));
  mkdirSync(join(dir, 'receipts'));
  mkdirSync(join(dir, 'dist'));
  writeFileSync(join(dir, 'dist', 'index.html'), '<!doctype html><div id="root"></div>');
  writeFileSync(join(dir, '.env'), `RECEIPTS_DIR=${join(dir, 'receipts')}\n`);
  return { envPath: join(dir, '.env'), dataDir: join(dir, 'data'), staticDir: join(dir, 'dist') };
}

/** Real HTTP (the tests' fetch only reaches the in-process API), with any Host header. */
function get(port: number, path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, headers }, (res) => {
      let body = '';
      res.on('data', (chunk: Buffer) => (body += chunk.toString()));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** A JSON POST over real HTTP, as the app sends it. */
function send(port: number, path: string, body: unknown): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = httpRequest(
      { host: '127.0.0.1', port, path, method: 'POST', headers: { Host: `localhost:${port}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } },
      (res) => {
        let text = '';
        res.on('data', (chunk: Buffer) => (text += chunk.toString()));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }));
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

describe('startServer: one program, one address', () => {
  test('serves the app and its API; the API guards are unchanged; the folder is released on close', async () => {
    const at = place();
    const running = await startServer({ ...at, port: 5371, log: () => undefined });
    try {
      expect(running.url).toBe('http://localhost:5371');
      // Email links point at the server itself when nothing else is set.
      expect(running.appUrl).toBe('http://localhost:5371');
      expect(await get(running.port, '/', { Host: 'localhost:5371' })).toMatchObject({ status: 200, body: expect.stringContaining('<div id="root">') });
      expect(await get(running.port, '/reports', { Host: 'localhost:5371' })).toMatchObject({ status: 200 });
      expect(await get(running.port, '/api/health', { Host: 'localhost:5371' })).toMatchObject({ status: 200, body: '{"ok":true}' });
      // DNS rebinding and cross-site reads are still refused…
      expect((await get(running.port, '/api/health', { Host: 'evil.example:5371' })).status).toBe(403);
      expect((await get(running.port, '/api/health', { Host: 'localhost:5371', 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
      // …and Google's return is still the one cross-site route (refused only for its missing state).
      expect((await get(running.port, `${GMAIL_CALLBACK_PATH}?state=x&code=y`, { Host: '127.0.0.1:5371', 'Sec-Fetch-Site': 'cross-site' })).status).not.toBe(403);
    } finally {
      await running.close();
    }
    // Closed: the data folder can be opened again.
    const again = await startServer({ ...at, port: 5371, log: () => undefined });
    await again.close();
  }, SLOW);

  test('it writes its log beside .env — what it says starting up is information, not a problem — and stops writing when closed', async () => {
    const at = place();
    const running = await startServer({ ...at, port: 5372 });
    let report: string;
    try {
      console.warn('[test] something to look at');
      report = (JSON.parse((await get(running.port, '/api/diagnostics', { Host: 'localhost:5372' })).body) as { report: string }).report;
    } finally {
      await running.close();
    }
    console.warn('[test] after closing');
    const log = readFileSync(join(dirname(at.envPath), 'logs', 'budget-calendar.log'), 'utf8');
    expect(log).toMatch(/INFO \[api\] listening on http:\/\/localhost:5372/);
    expect(log).toMatch(/WARN \[test\] something to look at/);
    expect(log).not.toContain('after closing');
    expect(report).toMatch(/Recent problems \(newest last\):\n {2}\S+ \S+ UTC \[test\] something to look at$/);
  }, SLOW);

  test('the desktop app opens at login unless the user said not to: applied at start, switched in Settings, remembered', async () => {
    const at = place();
    const told: boolean[] = [];
    const desktop = { setOpenAtLogin: (on: boolean) => void told.push(on) };
    // The desktop app can also show notifications (notify); Settings offers that switch only then.
    const running = await startServer({ ...at, port: 5373, log: () => undefined, desktop, notify: () => undefined });
    try {
      expect(told).toEqual([true]);
      expect(JSON.parse((await get(running.port, '/api/desktop', { Host: 'localhost:5373' })).body)).toEqual({ desktop: true, openAtLogin: true, notifications: true });
      const switched = await send(running.port, '/api/desktop', { openAtLogin: false });
      expect(switched).toMatchObject({ status: 200, body: JSON.stringify({ desktop: true, openAtLogin: false, notifications: true }) });
      expect(told).toEqual([true, false]);
      expect((await send(running.port, '/api/desktop', { openAtLogin: 'yes' })).status).toBe(400);
      // REGRESSION: Settings' Save (and the header's account filter) write the whole settings object from a copy loaded
      // before the switch was flipped — that must not undo it.
      expect((await send(running.port, '/api/rpc/saveSettings', { args: [{ lowBalanceThresholdCents: 5_000 }] })).status).toBe(200);
      expect(JSON.parse((await get(running.port, '/api/desktop', { Host: 'localhost:5373' })).body)).toEqual({ desktop: true, openAtLogin: false, notifications: true });
    } finally {
      await running.close();
    }
    const again = await startServer({ ...at, port: 5373, log: () => undefined, desktop });
    await again.close();
    expect(told).toEqual([true, false, false]);
    // Anywhere but the desktop app there is nothing to switch.
    const plain = await startServer({ ...place(), port: 5374, log: () => undefined });
    try {
      expect(JSON.parse((await get(plain.port, '/api/desktop', { Host: 'localhost:5374' })).body)).toEqual({ desktop: false, notifications: false });
      expect((await send(plain.port, '/api/desktop', { openAtLogin: true })).status).toBe(409);
    } finally {
      await plain.close();
    }
  }, SLOW);

  test('a taken port: the next free one when allowed, a plain message when not', async () => {
    const squatter = createServer();
    await new Promise<void>((resolve) => squatter.listen(5381, '127.0.0.1', () => resolve()));
    try {
      await expect(startServer({ ...place(), port: 5381, log: () => undefined })).rejects.toThrow(/Another program is already using the address Budget Calendar needs \(port 5381\)/);
      const running = await startServer({ ...place(), port: 5381, portFallback: true, log: () => undefined });
      expect(running.port).toBe(5382);
      expect(running.appUrl).toBe('http://localhost:5382');
      await running.close();
    } finally {
      squatter.close();
    }
  }, SLOW);
});
