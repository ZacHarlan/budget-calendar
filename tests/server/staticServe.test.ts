import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { serveApp } from '../../server/staticApp';

/** A built app in a folder, with a file beside (outside) it that must never be served. */
function built() {
  const parent = mkdtempSync(join(tmpdir(), 'budget-dist-'));
  const dist = join(parent, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>Budget Calendar</title><div id="root"></div>');
  writeFileSync(join(dist, 'assets', 'index-abc123.js'), 'export const app = 1;');
  writeFileSync(join(dist, 'favicon.svg'), '<svg/>');
  writeFileSync(join(parent, 'secret.txt'), 'not for the browser');
  const app = new Hono();
  app.get('/api/health', (c) => c.json({ ok: true }));
  serveApp(app, dist);
  const get = async (path: string) => {
    const response = await app.fetch(new Request(`http://localhost${path}`));
    return { status: response.status, type: response.headers.get('content-type'), headers: response.headers, body: await response.text() };
  };
  return { get };
}

describe('the built app, served by the API server', () => {
  test('/ is the page, with a strict Content-Security-Policy', async () => {
    const page = await built().get('/');
    expect(page).toMatchObject({ status: 200, type: 'text/html; charset=utf-8' });
    expect(page.body).toContain('<div id="root">');
    const csp = page.headers.get('content-security-policy')!;
    for (const rule of ["default-src 'self'", "script-src 'self'", "connect-src 'self'", "frame-ancestors 'none'", "object-src 'none'"]) expect(csp).toContain(rule);
    expect(page.headers.get('cache-control')).toBe('no-cache');
  });

  test('an app route (a reload on /reports) gets the page; a file gets itself', async () => {
    const { get } = built();
    expect((await get('/reports')).body).toContain('<div id="root">');
    expect((await get('/plan/debt')).body).toContain('<div id="root">');
    const script = await get('/assets/index-abc123.js');
    expect(script).toMatchObject({ status: 200, type: 'text/javascript; charset=utf-8', body: 'export const app = 1;' });
    expect(script.headers.get('cache-control')).toContain('immutable');
    expect((await get('/favicon.svg')).type).toBe('image/svg+xml');
  });

  test('a missing file is a 404, not the page; an unknown /api path is a JSON 404; the API still answers', async () => {
    const { get } = built();
    expect(await get('/assets/gone-999.js')).toMatchObject({ status: 404 });
    expect((await get('/assets/gone-999.js')).body).not.toContain('<div id="root">');
    expect(await get('/api/nothing-here')).toMatchObject({ status: 404, type: expect.stringContaining('application/json') });
    expect(await get('/api/health')).toMatchObject({ status: 200, body: '{"ok":true}' });
  });

  test('nothing outside the folder is reachable', async () => {
    const { get } = built();
    for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/%2e%2e/%2e%2e/secret.txt', '/..%2fsecret.txt', '/%00index.html']) {
      expect((await get(path)).body, path).not.toContain('not for the browser');
    }
  });
});
