import { resolve } from 'node:path';
import { DataFolderInUse } from './db/lock';
import { startServer } from './server';

/**
 * Development entrypoint (`npm run api`, started by init.sh beside Vite): the
 * API alone, on API_PORT exactly — Vite's dev server proxies /api to it and
 * serves the app. `npm start` (server/start.ts) is the one-program version.
 */

try {
  const running = await startServer({
    envPath: resolve(process.cwd(), '.env'),
    // Emails link to the page people use: Vite's, in development.
    appUrl: process.env.APP_URL || `http://localhost:${process.env.PORT || 5173}`,
  });
  const stop = () => void running.close().finally(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} catch (error) {
  console.error(`[api] ${error instanceof DataFolderInUse || (error instanceof Error && /already in use|already using/.test(error.message)) ? error.message : error}`);
  process.exit(1);
}
