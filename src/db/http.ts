import type { RepoApi } from '../types';

/**
 * The ONLY network code in src/ (arch-tested). Persistence lives in Postgres
 * behind the local API server (server/); this module is how the repository
 * layer reaches it. Always same-origin `/api/…` — the Vite dev server proxies
 * that to the API — so no third-party origin or credential ever appears here.
 */

/** An API failure with a message that is safe and useful to show the user. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Which data the app is showing: the user's own, or the made-up demo
 * household (server/demo). Every request says so; the server keeps the two
 * in separate databases, so demo mode never reads or writes the real one.
 */
let demoData = false;

export function setDemoData(on: boolean): void {
  demoData = on;
}

/** For an address the browser loads by itself (a receipt picture): the same choice, as a query. */
export const datasetQuery = (): string => (demoData ? '?dataset=demo' : '');

/** `body`: JSON, or a file (a Blob — a backup to restore) sent as its own bytes. */
export async function apiRequest<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const file = body instanceof Blob ? body : null;
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body !== undefined && { 'Content-Type': file ? file.type || 'application/octet-stream' : 'application/json' }),
        ...(demoData && { 'X-Budget-Dataset': 'demo' }),
      },
      // JSON cannot carry `undefined`; null is the wire encoding of "absent /
      // clear this field" (the server validates and maps it back).
      body: body === undefined ? undefined : (file ?? JSON.stringify(body, (_key, value) => (value === undefined ? null : value))),
    });
  } catch {
    throw new ApiError(0, 'unreachable', 'Budget Calendar isn’t answering. If it was closed, open it again.');
  }

  const isJson = response.headers.get('content-type')?.includes('application/json') ?? false;
  if (!isJson) {
    throw new ApiError(response.status, 'unreachable', 'Budget Calendar isn’t answering. If it was closed, open it again.');
  }
  const payload = (await response.json()) as { code?: unknown; message?: unknown } | null;
  if (!response.ok) {
    throw new ApiError(
      response.status,
      typeof payload?.code === 'string' ? payload.code : 'error',
      typeof payload?.message === 'string' ? payload.message : 'Something went wrong. Try again.',
    );
  }
  return payload as T;
}

/** Calls one `RepoApi` method on the server, fully typed end to end. */
export async function rpc<K extends keyof RepoApi>(
  method: K,
  ...args: Parameters<RepoApi[K]>
): Promise<Awaited<ReturnType<RepoApi[K]>>> {
  const { result } = await apiRequest<{ result: unknown }>('POST', `rpc/${method}`, { args });
  // null is the wire encoding of a void/undefined result.
  return (result ?? undefined) as Awaited<ReturnType<RepoApi[K]>>;
}
