import { afterEach, describe, expect, test, vi } from 'vitest';
import { ApiError, apiRequest, rpc } from '../../src/db/http';

afterEach(() => vi.unstubAllGlobals());

const stub = (impl: () => Promise<Response>) => {
  const mock = vi.fn(impl);
  vi.stubGlobal('fetch', mock);
  return mock;
};

describe('api client', () => {
  test('rpc posts args to the same-origin endpoint, encoding undefined as null', async () => {
    const mock = stub(async () => Response.json({ result: null }));
    expect(await rpc('updateTransaction', 5, { category: undefined, description: 'x' })).toBeUndefined();
    const [url, init] = mock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/rpc/updateTransaction');
    expect(JSON.parse(init.body as string)).toEqual({ args: [5, { category: null, description: 'x' }] });
  });

  test('surfaces the server-provided message and code', async () => {
    stub(async () => Response.json({ code: 'conflict', message: 'Already imported' }, { status: 409 }));
    const error = await apiRequest('GET', 'x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, code: 'conflict', message: 'Already imported' });
  });

  test('explains an unreachable or missing API server', async () => {
    stub(async () => {
      throw new TypeError('failed to fetch');
    });
    await expect(apiRequest('GET', 'health')).rejects.toThrow(/Budget Calendar isn’t answering\. If it was closed, open it again\./);
    stub(async () => new Response('<html></html>', { status: 404, headers: { 'content-type': 'text/html' } }));
    await expect(apiRequest('GET', 'health')).rejects.toThrow(/Budget Calendar isn’t answering\. If it was closed, open it again\./);
  });
});
