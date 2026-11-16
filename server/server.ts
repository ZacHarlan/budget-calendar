import { createServer, type Server } from 'node:http';
import { dirname, join } from 'node:path';
import { getRequestListener } from '@hono/node-server';
import pg from 'pg';
import type { DesktopNotice } from '../src/types';
import { categorizeAfterImport } from './ai/afterImport';
import { createAiClient } from './ai/clients';
import { createChatService } from './ai/chat/chatService';
import { createAiProvider } from './ai/models';
import { createWeeklyAssessor } from './ai/weeklyAssessment';
import { createReportService } from './ai/reportService';
import { createAlertService } from './alerts/alertService';
import { createGmail } from './alerts/gmail';
import { createApp, type DesktopHooks, GMAIL_CALLBACK_PATH } from './app';
import { createBackups } from './backup';
import { createBankSync } from './bankSync';
import { createPgDb, type Db } from './db/client';
import { migrate } from './db/migrate';
import { openPgliteDb } from './db/pglite';
import { createDatasetRouter } from './demo/datasetRouter';
import { createDemoBackend } from './demo/demoBackend';
import { loadAiConfig, loadConfig } from './env';
import { updateEnvFile } from './envFile';
import { openAtLogin } from './desktopSetting';
import { createOfxImporter } from './import/ofxImport';
import { captureConsole, createFileLog, type FileLog } from './log';
import { startJobs, syncLinkedNow, type SyncNowOutcome } from './jobs';
import { receiptFolderFor } from './receipts/receiptFolder';
import { createReceiptService } from './receipts/receiptService';
import { createNominatim, createOverpass } from './shopLocal/osm';
import { createPageReader } from './shopLocal/pageCheck';
import { createShopLocalService } from './shopLocal/shopLocalService';
import { createClaudeProductSearch } from './shopLocal/webSearch';
import { createRepos } from './repos';
import { drain } from './shutdown';
import { serveApp } from './staticApp';
import { todayISO } from '../src/services/dateUtils';

/**
 * The whole server — database, API, scheduled jobs, and (when `staticDir` is
 * given) the built web app — started in this process and stopped by
 * `close()`. One function for every way the app runs: `npm run api` in
 * development (beside Vite), `npm start` (one program, one address), and the
 * desktop app.
 */

export interface StartOptions {
  /** The .env the server reads and Settings writes. */
  envPath: string;
  /** The built-in database's folder; defaults to the config's (BUDGET_DATA_DIR, or data/ beside .env). */
  dataDir?: string;
  /** Defaults to API_PORT (5180). */
  port?: number;
  /** When the port is taken, try the next few instead of failing (not in development: Vite's proxy expects the one port). */
  portFallback?: boolean;
  /** Serve the built web app (Vite's dist/) at the same address. */
  staticDir?: string;
  /** The installed desktop app: lets Settings switch opening at login (applied from the saved setting at start; default on). */
  desktop?: DesktopHooks;
  /** The desktop app: shows a notification on the computer (the day's alerts; Settings › Email alerts can turn it off). */
  notify?: (notice: DesktopNotice) => void;
  /**
   * Where links in emails and the return from Google's sign-in go. Defaults
   * to APP_URL, else (in development) Vite's port, else this server's own address.
   */
  appUrl?: string;
  log?: (line: string) => void;
}

export interface RunningServer {
  url: string;
  port: number;
  /** Where email links and the Google sign-in return point. */
  appUrl: string;
  /** Stops jobs, lets paid-for background work finish (within a grace period), closes the database. */
  close: () => Promise<void>;
  /** The desktop app's Sync now: the linked accounts, at once. */
  syncNow: () => Promise<SyncNowOutcome>;
}

/** How long a stop waits for background model work (categorizing after a sync, a report run, a chat reply). */
const SHUTDOWN_GRACE_MS = 20_000;
/** Ports tried after a taken one, when falling back is allowed. */
const FALLBACK_PORTS = 10;

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

/**
 * Everything the server prints also goes to its log in the app folder's
 * logs/ (server/log.ts) — the desktop app has no terminal — including why
 * it couldn't start.
 */
export async function startServer(options: StartOptions): Promise<RunningServer> {
  const fileLog = createFileLog({ dir: join(dirname(options.envPath), 'logs') });
  const release = captureConsole(fileLog);
  try {
    const running = await boot(options, fileLog);
    return {
      ...running,
      close: async () => {
        await running.close();
        release();
      },
    };
  } catch (error) {
    fileLog.write('error', `could not start: ${error instanceof Error ? error.message : String(error)}`);
    release();
    throw error;
  }
}

async function boot(options: StartOptions, fileLog: FileLog): Promise<RunningServer> {
  const log = options.log ?? ((line: string) => console.info(`[api] ${line}`));
  const config = loadConfig(options.envPath);
  const dataDir = options.dataDir ?? config.dataDir;

  // Listen first (answering "starting" until ready), so the real port — which the
  // Google sign-in and email links need — is known before anything is built.
  let handler: ((request: Request) => Response | Promise<Response>) | null = null;
  const server = createServer(
    getRequestListener((request) => handler?.(request) ?? Response.json({ code: 'starting', message: 'Budget Calendar is starting — try again in a moment.' }, { status: 503 })),
  );
  const wanted = options.port ?? config.apiPort;
  let port = 0;
  for (let attempt = 0; ; attempt += 1) {
    try {
      port = await listen(server, wanted + attempt);
      break;
    } catch (error) {
      const taken = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
      if (!taken || !options.portFallback || attempt >= FALLBACK_PORTS) {
        throw taken ? new Error(`Another program is already using the address Budget Calendar needs (port ${wanted}). Close it, then open Budget Calendar again.`) : error;
      }
    }
  }
  const url = `http://localhost:${port}`;
  const appUrl = options.appUrl ?? config.appUrl ?? url;

  let db: Db;
  try {
    db = config.databaseUrl ? createPgDb(new pg.Pool({ connectionString: config.databaseUrl, max: 5 })) : await openPgliteDb(dataDir);
  } catch (error) {
    await new Promise((resolve) => server.close(resolve));
    throw error;
  }
  log(db.kind === 'postgres' ? 'database: Postgres server' : `database: built-in, in ${dataDir}`);
  // Backups of the built-in database live beside .env (in the per-user folder, that's its backups/).
  const backups = createBackups({ db, backupsDir: join(dirname(options.envPath), 'backups') });
  const before = await backups.beforeMigrations();
  if (before) log(`backed up before updating the database: ${before}`);
  const ran = await migrate(db);
  if (ran.length > 0) log(`applied migrations: ${ran.join(', ')}`);

  const repos = createRepos(db);
  const ai = createAiProvider({
    loadConfig: (pending) => loadAiConfig(options.envPath, process.env, pending),
    chosen: () => repos.aiChoices(),
    createClient: createAiClient,
    // Settings › AI connection saves the service and its key here.
    saveConfig: (values) => updateEnvFile(options.envPath, values),
  });
  const reports = createReportService({ db, ai });
  await reports.failInterruptedRuns();
  const chat = createChatService({ db, repos, ai });
  await chat.failInterrupted();
  // The folder is Settings › Receipts' (else RECEIPTS_DIR, else iCloud Drive/Receipts), found again on each check.
  const receipts = createReceiptService({ db, repos, ai, folder: async () => receiptFolderFor((await repos.getSettings()).receiptsFolder ?? config.receiptsDir) });
  await receipts.failInterrupted();

  const bankSync = createBankSync({
    db,
    repos,
    envPath: options.envPath,
    // New transactions get categorized as they arrive, unless switched off in Settings.
    afterImport: categorizeAfterImport(repos, reports),
  });
  const gmail = createGmail({ envPath: options.envPath, redirectUri: `http://127.0.0.1:${port}${GMAIL_CALLBACK_PATH}` });
  const weeklyCheckIn = createWeeklyAssessor({ db, repos, ai });
  const ofx = createOfxImporter({ db, repos, afterImport: categorizeAfterImport(repos, reports) });
  // Shop Local's web search needs an Anthropic API key (Bedrock has no web search): read from .env each time, like every key.
  const shopLocal = createShopLocalService({
    db,
    repos,
    geocoder: createNominatim(),
    stores: createOverpass(),
    pages: createPageReader(),
    productSearch: () => {
      const apiKey = loadAiConfig(options.envPath, process.env).keys.anthropic;
      return apiKey ? createClaudeProductSearch({ apiKey }) : null;
    },
  });
  await shopLocal.failInterrupted();
  const alerts = createAlertService({ db, repos, gmail, appUrl, assess: (today) => weeklyCheckIn.forWeek(today), localDeals: (today) => shopLocal.dealsForEmail(today), notify: options.notify });
  const app = createApp({ db, repos, bankSync, reports, alerts, gmail, ai, chat, receipts, ofx, shopLocal, appUrl, backups, about: { folder: dirname(options.envPath), log: fileLog }, desktop: options.desktop, notifies: Boolean(options.notify) });
  // The installed desktop app opens at login unless the user said not to (Settings › General).
  if (options.desktop) options.desktop.setOpenAtLogin(await openAtLogin(db));
  if (options.staticDir) serveApp(app, options.staticDir);

  // Demo mode's made-up household lives in its own in-memory database; the app's requests say which they want.
  const router = createDatasetRouter({
    live: app.fetch,
    today: todayISO,
    demo: (today) =>
      createDemoBackend({
        today,
        appUrl,
        ai: (demoRepos) =>
          createAiProvider({
            loadConfig: (pending) => loadAiConfig(options.envPath, process.env, pending),
            chosen: () => demoRepos.aiChoices(),
            createClient: createAiClient,
          }),
      }),
  });
  handler = router.fetch;
  log(`listening on ${url}${options.staticDir ? ' (the app and its API)' : ''}`);
  // The interval is a setting (Settings › Bank), read on every check; .env's SIMPLEFIN_AUTO_SYNC_HOURS is the default.
  const autoSyncHours = async () => (await repos.getSettings()).autoSyncHours ?? config.autoSyncHours;
  const stopJobs = startJobs({ bankSync, repos, autoSyncHours, alerts, receipts, shopLocal, backups });

  let closing: Promise<void> | null = null;
  return {
    url,
    port,
    appUrl,
    syncNow: () => syncLinkedNow({ bankSync, repos }),
    close: () =>
      (closing ??= (async () => {
        stopJobs();
        await new Promise((resolve) => server.close(resolve));
        // Let answers already paid for be stored before the database closes — within reason.
        await drain([bankSync.whenIdle(), reports.whenIdle(), chat.whenIdle(), receipts.whenIdle(), shopLocal.whenIdle(), router.close()], SHUTDOWN_GRACE_MS);
        await db.close();
      })()),
  };
}
