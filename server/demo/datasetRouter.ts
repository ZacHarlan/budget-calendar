import type { ISODate } from '../../src/types';
import type { DemoBackend } from './demoBackend';

/**
 * Which dataset a request is for. The web app marks every API call it makes
 * in demo mode with `X-Budget-Dataset: demo`; a URL the browser loads by
 * itself (a receipt picture) carries `?dataset=demo` instead. Anything else
 * is the real data — so a request that forgets to say is never demo, and
 * never the reverse.
 */
export const DATASET_HEADER = 'x-budget-dataset';

export const isDemoRequest = (request: Request): boolean =>
  request.headers.get(DATASET_HEADER) === 'demo' || new URL(request.url).searchParams.get('dataset') === 'demo';

/**
 * Sends demo requests to the demo backend, built on first use and rebuilt
 * when the day changes (so its history always ends today — what was changed
 * in the demo resets with it).
 */
export function createDatasetRouter({
  live,
  demo,
  today,
}: {
  live: (request: Request) => Response | Promise<Response>;
  demo: (today: ISODate) => Promise<DemoBackend>;
  today: () => ISODate;
}): { fetch: (request: Request) => Promise<Response>; close: () => Promise<void> } {
  let current: { day: ISODate; backend: Promise<DemoBackend> } | null = null;
  const backendFor = (day: ISODate) => {
    if (current?.day !== day) {
      const previous = current?.backend;
      current = { day, backend: demo(day) };
      // A failed build is not cached: the next demo request tries again.
      current.backend.catch(() => {
        if (current?.day === day) current = null;
      });
      void previous?.then((old) => old.close()).catch(() => undefined);
    }
    return current.backend;
  };
  return {
    fetch: async (request) => (isDemoRequest(request) ? (await backendFor(today())).app.fetch(request) : live(request)),
    close: async () => {
      await current?.backend.then((backend) => backend.close()).catch(() => undefined);
    },
  };
}
