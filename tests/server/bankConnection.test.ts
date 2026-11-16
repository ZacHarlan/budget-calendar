import { readFileSync, writeFileSync } from 'node:fs';
import { beforeEach, describe, expect, test } from 'vitest';
import { getDemoBackend, getTestBackend, resetTestBackend, simplefinUpstream, type TestBackend } from '../support/backend';

const CLAIM_URL = 'https://bridge.test/simplefin/claim/demo-token-123';
const ACCESS_URL = 'https://user123:s3cretpass@bridge.test/simplefin';
const TOKEN = Buffer.from(CLAIM_URL).toString('base64');

let backend: TestBackend;
const env = () => readFileSync(backend.envPath, 'utf8');
const post = async (app: { fetch: (request: Request) => Response | Promise<Response> }, path: string, body?: unknown) => {
  const response = await app.fetch(
    new Request(`http://localhost/api/${path}`, { method: 'POST', ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) }),
  );
  return { status: response.status, text: await response.text() };
};

beforeEach(async () => {
  await resetTestBackend();
  backend = await getTestBackend();
  writeFileSync(backend.envPath, 'RECEIPTS_DIR=/nowhere\n'); // not connected
});

describe('Settings › Bank: connecting with a setup token', () => {
  test('the token is claimed at once; only the access URL is kept, and it never comes back', async () => {
    simplefinUpstream.handler = async (url, init) => (url === CLAIM_URL && init?.method === 'POST' ? new Response(ACCESS_URL) : new Response('', { status: 404 }));
    const connected = await post(backend.app, 'simplefin/connection', { token: ` ${TOKEN.slice(0, 20)}\n${TOKEN.slice(20)} ` });
    expect(connected.status).toBe(200);
    expect(JSON.parse(connected.text)).toMatchObject({ configured: true, connected: true });
    expect(simplefinUpstream.calls).toEqual([CLAIM_URL]); // one request
    expect(env()).toMatch(new RegExp(`^SIMPLEFIN_ACCESS_URL=${ACCESS_URL.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}$`, 'm'));
    expect(env()).not.toContain(TOKEN);
    // Neither the answer nor the status carries the connection's address or its password.
    const status = await (await backend.app.fetch(new Request('http://localhost/api/simplefin/status'))).text();
    for (const text of [connected.text, status]) {
      expect(text).not.toContain('s3cretpass');
      expect(text).not.toContain('bridge.test');
    }
  });

  test('a token that isn’t one, or that SimpleFIN refuses, saves nothing', async () => {
    const notAToken = await post(backend.app, 'simplefin/connection', { token: Buffer.from('http://insecure.example/claim').toString('base64') });
    expect(notAToken).toMatchObject({ status: 400, text: expect.stringContaining("isn't a SimpleFIN setup token") });
    expect((await post(backend.app, 'simplefin/connection', { token: 'not base64 at all!' })).status).toBe(400);

    simplefinUpstream.handler = async () => new Response('', { status: 403 });
    const spent = await post(backend.app, 'simplefin/connection', { token: TOKEN });
    expect(spent).toMatchObject({ status: 403, text: expect.stringContaining('works once') });
    expect(env()).not.toMatch(/SIMPLEFIN_ACCESS_URL=.+/);
    expect(env()).not.toContain(TOKEN);
  });

  test('Disconnect forgets the connection here', async () => {
    writeFileSync(backend.envPath, `SIMPLEFIN_ACCESS_URL=${ACCESS_URL}\n`);
    const removed = await post(backend.app, 'simplefin/connection/remove');
    expect(JSON.parse(removed.text)).toMatchObject({ connected: false });
    expect(env()).toMatch(/^SIMPLEFIN_ACCESS_URL=$/m);
  });

  test('the demo can never connect or disconnect a bank', async () => {
    const demo = (await getDemoBackend()).app;
    expect((await post(demo, 'simplefin/connection', { token: TOKEN })).status).toBe(403);
    expect((await post(demo, 'simplefin/connection/remove')).status).toBe(403);
  });
});
