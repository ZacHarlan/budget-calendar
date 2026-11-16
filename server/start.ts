import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareAppFolder, resolveAppHome } from './appFolder';
import { DataFolderInUse } from './db/lock';
import { startServer } from './server';

/**
 * `npm start`: Budget Calendar as one program at one address — the API and
 * the built web app (dist/) from the same server. Build first (`npm run
 * build`). The port is API_PORT (5180) unless taken, then the next free one;
 * links in emails point at whatever address it runs on (or APP_URL).
 *
 * Everything of the person using it lives in the per-user folder
 * (server/appFolder.ts) — or, in a developer's checkout with its own .env,
 * right there, the same data `bash init.sh` uses.
 */

const here = dirname(fileURLToPath(import.meta.url));
// Bundled into dist-server/, the app is in ../dist; run from server/ with tsx, it is too.
const staticDir = process.env.BUDGET_APP_DIR ?? [join(here, '../dist'), resolve(process.cwd(), 'dist')].find((dir) => existsSync(join(dir, 'index.html')));

if (!staticDir) {
  console.error('Budget Calendar: the web app is not built yet. Run `npm run build`, then `npm start`.');
  process.exit(1);
}

const home = resolveAppHome();
try {
  const envPath = prepareAppFolder(home.folder);
  const running = await startServer({ envPath, staticDir, portFallback: true });
  console.info(`Budget Calendar is running at ${running.url} — your data: ${home.folder}${home.source === 'checkout' ? ' (this checkout)' : ''}`);
  // The same stop the desktop app calls on quit. SIGBREAK: Ctrl+Break in a Windows console.
  const stop = () => void running.close().finally(() => process.exit(0));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) process.on(signal, stop);
} catch (error) {
  console.error(`Budget Calendar could not start: ${error instanceof DataFolderInUse || (error instanceof Error && /already in use|already using/.test(error.message)) ? error.message : error}`);
  process.exit(1);
}
