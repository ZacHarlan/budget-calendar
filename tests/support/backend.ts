import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Hono } from 'hono';
import { createApp } from '../../server/app';
import type { AiClient } from '../../server/ai/client';
import { categorizeAfterImport } from '../../server/ai/afterImport';
import { createAlertService, type AlertService } from '../../server/alerts/alertService';
import { createGmail, type Gmail } from '../../server/alerts/gmail';
import { createChatService, type ChatService } from '../../server/ai/chat/chatService';
import { createAiProvider, type AiProvider } from '../../server/ai/models';
import { createBackups, type Backups } from '../../server/backup';
import { AI_KEYS, loadAiConfig } from '../../server/env';
import { updateEnvFile } from '../../server/envFile';
import { createWeeklyAssessor } from '../../server/ai/weeklyAssessment';
import { createReportService, type ReportService } from '../../server/ai/reportService';
import { createBankSync, type BankSync } from '../../server/bankSync';
import type { Db } from '../../server/db/client';
import { migrate } from '../../server/db/migrate';
import { createPgliteDb } from '../../server/db/pglite';
import { isDemoRequest } from '../../server/demo/datasetRouter';
import { createDemoBackend, type DemoBackend } from '../../server/demo/demoBackend';
import { todayISO } from '../../src/services/dateUtils';
import { createOfxImporter } from '../../server/import/ofxImport';
import { createReceiptFolder } from '../../server/receipts/receiptFolder';
import { createReceiptService, type ReceiptService } from '../../server/receipts/receiptService';
import { createRepos, type Repos } from '../../server/repos';
import type { OsmStore } from '../../server/shopLocal/osm';
import { createPageReader } from '../../server/shopLocal/pageCheck';
import type { ResearchQuery } from '../../server/shopLocal/privacy';
import { createShopLocalService, type ShopLocalService } from '../../server/shopLocal/shopLocalService';
import { createFileLog, type FileLog } from '../../server/log';
import type { ProductSearch } from '../../server/shopLocal/webSearch';
import type { DesktopNotice, ShopLocalArea } from '../../src/types';

/**
 * In-process test backend: the real API app + real SQL on PGlite (Postgres
 * compiled to WASM), with the real migrations applied. No Docker, no ports.
 * Created lazily, once per test file; `resetTestBackend()` wipes data.
 */

export interface TestBackend {
  db: Db;
  /** Backups of the (in-memory) database, kept in a temporary folder. */
  backups: Backups;
  repos: Repos;
  bankSync: BankSync;
  reports: ReportService;
  alerts: AlertService;
  gmail: Gmail;
  ai: AiProvider;
  chat: ChatService;
  receipts: ReceiptService;
  shopLocal: ShopLocalService;
  app: Hono;
  envPath: string;
  /** The server's log, in logs/ beside .env (what Settings › About's diagnostics read). */
  log: FileLog;
}

export const TEST_ACCESS_URL = 'https://user:secret@bridge.test/simplefin';

type Upstream = (url: string, init?: RequestInit) => Promise<Response>;

/** What "SimpleFIN" answers in tests. Tests must set it; the default fails loudly. */
export const simplefinUpstream: { handler: Upstream; calls: string[] } = {
  handler: async () => {
    throw new Error('Test tried to reach SimpleFIN without setting simplefinUpstream.handler');
  },
  calls: [],
};

/** The receipts folder in tests (a temporary one), and the image-tool commands that were run. */
export const receiptsInbox: { dir: string; commands: { command: string; args: string[] }[] } = {
  dir: join(mkdtempSync(join(tmpdir(), 'budget-receipts-')), 'Receipts'),
  commands: [],
};

/** What "Bedrock" answers to the model-list request in tests. Tests must set it. */
const unreachableBedrock: Upstream = async () => {
  throw new Error('Test tried to reach Bedrock without setting bedrockUpstream.handler');
};
export const bedrockUpstream: { handler: Upstream; calls: { url: string; init?: RequestInit }[] } = { handler: unreachableBedrock, calls: [] };

/** What "Google" answers in tests (OAuth token endpoint, Gmail send). Tests must set it. */
export const googleUpstream: { handler: Upstream; calls: { url: string; init?: RequestInit }[] } = {
  handler: async () => {
    throw new Error('Test tried to reach Google without setting googleUpstream.handler');
  },
  calls: [],
};

/** What "Gmail's SMTP server" does in tests (app-password sending). Records every message; never touches the network. */
export const smtpUpstream: { sent: { auth: { user: string; pass: string }; message: { from: string; to: string[]; subject: string; text: string; html: string } }[]; fail?: { code?: string; responseCode?: number } } = {
  sent: [],
};

/** Notifications the alert service asked the computer to show (the desktop app's part, stood in for). */
export const desktopNotices: { shown: DesktopNotice[] } = { shown: [] };

/** The alert service's clock; tests set it to a fixed moment. */
export const alertClock = { now: () => Date.now() };

/** The report service's clock (auto-categorize back-off); tests set it to a fixed moment. */
export const aiClock = { now: () => Date.now() };

/** The "model" in tests. Null = Bedrock not configured. Tests never reach AWS. */
export const fakeAi: { client: AiClient | null } = { client: null };

const offline = async (): Promise<never> => {
  throw new Error('Test tried to reach OpenStreetMap without setting shopLocalUpstream');
};
/**
 * Shop Local's outside services, stood in for: OpenStreetMap (finding a place,
 * the shops near it) and the web search (null = no Anthropic key saved).
 * Every request is recorded, so tests can see exactly what would have left.
 */
export const shopLocalUpstream: {
  locate: (query: string) => Promise<ShopLocalArea | null>;
  stores: (lat: number, lon: number, miles: number) => Promise<OsmStore[]>;
  search: ProductSearch | null;
  /** Store pages by address (HTML); any other address can't be reached, robots.txt is absent unless given. */
  pages: Record<string, string>;
  calls: { locate: string[]; stores: { lat: number; lon: number; miles: number }[]; searches: ResearchQuery[]; pages: string[] };
} = { locate: offline, stores: offline, search: null, pages: {}, calls: { locate: [], stores: [], searches: [], pages: [] } };

let backend: Promise<TestBackend> | null = null;

export function getTestBackend(): Promise<TestBackend> {
  backend ??= (async () => {
    const db = createPgliteDb();
    await migrate(db);
    const envPath = join(mkdtempSync(join(tmpdir(), 'budget-test-')), '.env');
    writeFileSync(envPath, `SIMPLEFIN_ACCESS_URL=${TEST_ACCESS_URL}\n`);
    const repos = createRepos(db);
    // The real provider (Settings' model outranks .env's), with the model itself faked:
    // "configured" means a test put a fake client in place, or saved a key in the test .env
    // (Settings › AI connection; the shell's environment is never read).
    const ai = createAiProvider({
      loadConfig: (pending) =>
        fakeAi.client ? { provider: 'bedrock', keys: { bedrock: 'test-bearer-token' }, region: 'us-east-1', model: fakeAi.client.model } : loadAiConfig(envPath, {}, pending),
      chosen: () => repos.aiChoices(),
      createClient: ({ model }) => ({ ...fakeAi.client!, model }),
      saveConfig: (values) => updateEnvFile(envPath, values),
      fetchImpl: (url, init) => {
        bedrockUpstream.calls.push({ url, init });
        return bedrockUpstream.handler(url, init);
      },
    });
    const reports = createReportService({ db, ai, now: () => aiClock.now() });
    const chat = createChatService({ db, repos, ai });
    // The receipts folder is a temporary one; macOS's image tool is stood in for by a plain copy.
    mkdirSync(receiptsInbox.dir, { recursive: true });
    const receipts = createReceiptService({
      db,
      repos,
      ai,
      // Settings › Receipts' folder when set, as the server does; else the temporary one.
      folder: async () =>
        createReceiptFolder((await repos.getSettings()).receiptsFolder ?? receiptsInbox.dir, async (command, args) => {
          receiptsInbox.commands.push({ command, args });
          if (command === 'sips') copyFileSync(args[args.indexOf('--out') - 1]!, args[args.indexOf('--out') + 1]!);
        }),
    });
    const bankSync = createBankSync({
      db,
      repos,
      envPath,
      fetchImpl: (url, init) => {
        simplefinUpstream.calls.push(url);
        return simplefinUpstream.handler(url, init);
      },
      afterImport: categorizeAfterImport(repos, reports),
    });
    const gmail = createGmail({
      envPath,
      redirectUri: 'http://127.0.0.1:5180/api/alerts/gmail/callback',
      fetchImpl: (url, init) => {
        googleUpstream.calls.push({ url, init });
        return googleUpstream.handler(url, init);
      },
      smtp: (auth) => ({
        sendMail: async (message) => {
          if (smtpUpstream.fail) throw Object.assign(new Error('smtp refused'), smtpUpstream.fail);
          smtpUpstream.sent.push({ auth, message });
          return {};
        },
      }),
    });
    const weeklyCheckIn = createWeeklyAssessor({ db, repos, ai });
    const ofx = createOfxImporter({ db, repos, afterImport: categorizeAfterImport(repos, reports) });
    const backups = createBackups({ db, backupsDir: join(dirname(envPath), 'backups') });
    const shopLocal = createShopLocalService({
      db,
      repos,
      geocoder: {
        locate: (query) => {
          shopLocalUpstream.calls.locate.push(query);
          return shopLocalUpstream.locate(query);
        },
      },
      stores: {
        storesNear: (lat, lon, miles) => {
          shopLocalUpstream.calls.stores.push({ lat, lon, miles });
          return shopLocalUpstream.stores(lat, lon, miles);
        },
      },
      // The real page reader (address checks, robots, extraction), with the web stood in for.
      pages: createPageReader({
        get: async (url): Promise<{ status: number; headers: Record<string, string>; body: string }> => {
          shopLocalUpstream.calls.pages.push(url.href);
          const html = shopLocalUpstream.pages[url.href];
          if (html !== undefined) return { status: 200, headers: { 'content-type': 'text/html' }, body: html };
          if (url.pathname === '/robots.txt') return { status: 404, headers: {}, body: '' };
          throw new Error('unreachable');
        },
      }),
      productSearch: () => {
        const search = shopLocalUpstream.search;
        return search && { model: search.model, search: (query) => (shopLocalUpstream.calls.searches.push(query), search.search(query)) };
      },
    });
    const alerts = createAlertService({
      db,
      repos,
      gmail,
      appUrl: 'http://localhost:5173',
      assess: (today) => weeklyCheckIn.forWeek(today),
      localDeals: (today) => shopLocal.dealsForEmail(today),
      notify: (notice) => desktopNotices.shown.push(notice),
      now: () => alertClock.now(),
    });
    // The log startServer keeps in the app folder's logs/ (Settings › About's diagnostics read it).
    const log = createFileLog({ dir: join(dirname(envPath), 'logs') });
    const app = createApp({ db, repos, bankSync, reports, alerts, gmail, ai, chat, receipts, ofx, shopLocal, appUrl: 'http://localhost:5173', backups, maxRestoreBytes: 5 * 1024 * 1024, about: { folder: dirname(envPath), log } });
    return { db, repos, bankSync, reports, alerts, gmail, ai, chat, receipts, shopLocal, app, envPath, backups, log };
  })();
  return backend;
}

export async function resetTestBackend(): Promise<void> {
  const { db, reports, bankSync, chat, receipts, shopLocal, envPath, ai } = await getTestBackend();
  // Never truncate under background work: a report run, categorizing after a sync, a chat reply.
  await reports.whenIdle();
  await bankSync.whenIdle();
  await chat.whenIdle();
  await receipts.whenIdle();
  await shopLocal.whenIdle();
  shopLocalUpstream.locate = offline;
  shopLocalUpstream.stores = offline;
  shopLocalUpstream.search = null;
  shopLocalUpstream.pages = {};
  shopLocalUpstream.calls = { locate: [], stores: [], searches: [], pages: [] };
  for (const name of readdirSync(receiptsInbox.dir)) rmSync(join(receiptsInbox.dir, name), { recursive: true, force: true });
  receiptsInbox.commands.length = 0;
  reports.clearAutoCategorizeBackoff();
  ai.clearKeyRefused();
  // Every table but the migration log — so a table added later is never left holding one test's rows for the next.
  const { rows: tables } = await db.query<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'`);
  await db.exec(`TRUNCATE ${tables.map((table) => `"${table.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
  simplefinUpstream.calls.length = 0;
  googleUpstream.calls.length = 0;
  bedrockUpstream.calls.length = 0;
  bedrockUpstream.handler = unreachableBedrock;
  // A key saved through Settings in one test is gone for the next.
  updateEnvFile(envPath, Object.fromEntries(Object.values(AI_KEYS).map((key) => [key, ''])));
  smtpUpstream.sent.length = 0;
  delete smtpUpstream.fail;
  alertClock.now = () => Date.now();
  desktopNotices.shown.length = 0;
  aiClock.now = () => Date.now();
  fakeAi.client = null;
}

/** `fetch` for tests: same-origin /api/* goes to the in-process app; nothing else is reachable. */
/** The demo household's backend (server/demo), built on first use — with the faked model, like the rest of the tests. */
let demoBackend: Promise<DemoBackend> | null = null;
export function getDemoBackend(): Promise<DemoBackend> {
  demoBackend ??= createDemoBackend({
    today: todayISO(),
    appUrl: 'http://localhost:5173',
    ai: (repos) =>
      createAiProvider({
        loadConfig: () => ({ provider: 'bedrock', keys: fakeAi.client ? { bedrock: 'test-bearer-token' } : {}, region: 'us-east-1', model: fakeAi.client?.model ?? 'anthropic.claude-opus-5' }),
        chosen: () => repos.aiChoices(),
        createClient: ({ model }) => ({ ...fakeAi.client!, model }),
        fetchImpl: () => Promise.reject(new Error('Test tried to reach Bedrock from the demo')),
      }),
  });
  return demoBackend;
}

export async function testFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  if (!url.startsWith('/api/')) throw new TypeError(`Blocked network call in tests: ${url}`);
  // A file the page sends (a jsdom Blob) is bytes to Node's Request, as it would be in a browser.
  const body = init?.body as unknown;
  let sent: RequestInit | undefined = init;
  if (body && typeof body === 'object' && 'arrayBuffer' in body && !(body instanceof ArrayBuffer) && !ArrayBuffer.isView(body)) {
    sent = { ...init, body: new Uint8Array(await (body as Blob).arrayBuffer()) };
  }
  // The same routing the server does (server/demo/datasetRouter): demo requests never reach the test database.
  const request = new Request(`http://localhost${url}`, sent);
  return isDemoRequest(request) ? (await getDemoBackend()).app.fetch(request) : (await getTestBackend()).app.fetch(request);
}
