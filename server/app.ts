import { Hono } from 'hono';
import { ZodError } from 'zod';
import type { RepoApi } from '../src/types';
import { AiError } from './ai/client';
import type { ChatService } from './ai/chat/chatService';
import { CalMediaRefused, createCalMedia, isCalSlot } from './cal/calMedia';
import { createCalToday } from './cal/calToday';
import { openAtLogin, saveOpenAtLogin } from './desktopSetting';
import { diagnosticsReport } from './diagnostics';
import type { FileLog } from './log';
import { APP_VERSION } from './version';
import { MAX_CLIP_BYTES, MAX_PHOTO_BYTES } from '../src/services/cal';
import type { ReceiptService } from './receipts/receiptService';
import type { OfxImporter } from './import/ofxImport';
import { OfxError } from './import/ofx';
import type { AiProvider } from './ai/models';
import { BackupRefused, type Backups } from './backup';
import { createAttention } from './attention';
import { ReceiptUploadRefused } from './receipts/receiptService';
import { ProductRefused } from './receipts/products';
import { type ShopLocalService, ShopLocalRefused } from './shopLocal/shopLocalService';
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_PICTURES } from '../src/services/receipts';
import { bodyLimit } from 'hono/body-limit';
import { promptsConfig } from './ai/prompts';
import { editedPrompts } from '../src/services/aiModels';
import type { ReportService } from './ai/reportService';
import type { AlertService } from './alerts/alertService';
import { type Gmail, GmailError } from './alerts/gmail';
import type { BankSync } from './bankSync';
import type { Db } from './db/client';
import { ConflictError, type Repos } from './repos';
import { SimplefinError } from './simplefin';
import { aiConnectionRemoveRequest, aiConnectionRequest, aiPromptsRequest, budgetTestRequest, celebrationSeenRequest, desktopRequest, receiptUploadRequest, simplefinConnectRequest, chatId, gmailAppPasswordRequest, chatMessageRequest, correctionRequest, gmailStartRequest, ofxCommitRequest, ofxPreviewRequest, amazonImportRequest, amazonRemoveRequest, shopLocalLocateRequest, shopLocalPeriod, storeOwnershipRequest, shoppingAddRequest, shoppingBoughtRequest, shoppingAnswerRequest, productFeedbackRequest, listingFlagRequest, productChangesRequest, productId, productMergeRequest, receiptId, receiptLine, removeBatchesRequest, receiptLinkRequest, reportRequest, rpcArgs, syncRequest, testEmailRequest } from './validation';

/**
 * The HTTP API. Single-user and loopback-only, but it fronts bank data, so:
 * requests must come from this machine's own pages (Host + Sec-Fetch-Site
 * checks defeat DNS-rebinding and cross-site reads), every RPC argument is
 * schema-validated, and unknown errors are never echoed to the client.
 *
 *   POST /api/rpc/<RepoApi method>   body: { args: [...] } → { result }
 *   GET  /api/simplefin/status
 *   POST /api/simplefin/connection | /connection/remove   Settings › Bank: claim a setup token / forget the connection — 403 in the demo
 *   GET  /api/simplefin/accounts     one SimpleFIN request → preview
 *   POST /api/simplefin/sync         body: { choices }     → result
 *   GET  /api/ai/status              which AI service, whether it has a key (never the key), which model
 *   GET  /api/ai/models              the models the service offers (a free listing)
 *   POST /api/ai/connection | /connection/remove   Settings › AI: service + key (checked, written to .env) — 403 in the demo
 *   GET|POST /api/ai/prompts         the four editable prompts: built-in text, rules, the user's saved versions
 *   GET  /api/ai/summary?periodStart&periodEnd   live aggregates — never calls the model
 *   GET  /api/ai/reports/latest[?periodStart&periodEnd]   { latest, latestCompleted (for that period) }
 *   POST /api/ai/reports             body: { periodStart, periodEnd } → 202, runs in background
 *   POST /api/ai/apply-categories    write AI categories onto uncategorized rows
 *   POST /api/ai/corrections         body: { transactionId, merchant, category } — fix what the AI learned; sticks
 *   GET  /api/alerts/status | /preview   POST /api/alerts/test | /budget-test
 *   POST /api/alerts/gmail/start → { url }   GET /api/alerts/gmail/callback (Google's redirect)
 *   POST /api/alerts/gmail/app-password | /disconnect   (app password: written to .env, never returned — 403 in the demo)
 *   /api/ai/chat/…, /api/receipts/…, /api/import/ofx/…   the chat, receipts and OFX history (see their routes below)
 *   GET /api/about (version, database, the app's folder), /api/diagnostics (a shareable report — 403 in the demo)   Settings › About
 *   GET /api/cal/today (the greeting, the next celebration), POST /api/cal/celebrations/seen — Cal around the app
 *   GET /api/cal/media (what's there), /api/cal/media/:slot (the photo or a clip; byte ranges for video); POST /api/cal/media/:slot (the file as the body), /:slot/remove, /remove-all — Cal's picture, 403 to change in the demo
 *   POST /api/receipts/upload       { pictures: [{ name, jpeg (base64), hash (the original's SHA-256) }] } (≤ 20) — 403 in the demo
 *   POST /api/products/:id (rename), /api/products/:id/merge { into }, /api/receipts/:id/lines/:line/split — products from receipts
 *   GET /api/import/amazon, POST /api/import/amazon/preview|commit { shipments, fileName }, /remove { ids } — Amazon order history (403 in the demo)
 *   GET /api/shop-local, /api/shop-local/products/:id (its listings), /api/shop-local/summary?from&to (the figures), /businesses, /trend; POST /api/shop-local/locate { query }, /stores/refresh, /run, /research/:productId,
 *     /stores/:id/ownership { ownership } — Shop Local (those POSTs 403 in the demo)
 *   GET/POST /api/shop-local/list, POST /list/:id/bought|remove|answer, /products/:id/feedback, /listings/:id/flag — the shopping list and the user's say; GET /api/shop-local/coming-up — bought regularly, due soon, cheaper locally
 *   GET  /api/backup/status | /api/backup (download)   POST /api/backup/restore (the file as the body)   Settings › Your data — 403 in the demo
 *   GET  /api/attention               what has stopped working (email, AI key, bank, backups) — read from what's known, no outside call; none in the demo
 *   GET  /api/health | /api/status   (status: the database kind and row counts, for agent-status.sh)
 */

export const GMAIL_CALLBACK_PATH = '/api/alerts/gmail/callback';

interface AppDeps {
  db: Db;
  repos: Repos;
  bankSync: BankSync;
  reports: ReportService;
  alerts: AlertService;
  gmail: Gmail;
  /** Which Claude model is in effect, and the ones Bedrock offers. */
  ai: AiProvider;
  chat: ChatService;
  receipts: ReceiptService;
  ofx: OfxImporter;
  /** Shop Local: stores near the shopping area, and product lookups. */
  shopLocal: ShopLocalService;
  /** The web app's address, where the browser returns after connecting Gmail. */
  appUrl: string;
  /** The demo household's API: nothing here may change the real setup (keys, email). */
  demo?: boolean;
  /** Backups of the built-in database (absent: none here, as in the demo). */
  backups?: Backups;
  /** The biggest backup file a restore accepts. */
  maxRestoreBytes?: number;
  /** Settings › About: the app's folder (settings, database, backups, logs) and its log (absent in the demo). */
  about?: { folder: string; log?: FileLog };
  /** Present only in the installed desktop app: what the computer is told about opening it at login. */
  desktop?: DesktopHooks;
  /** The desktop app can show notifications on the computer (Settings offers the switch only then). */
  notifies?: boolean;
}

/** What the desktop app lets the server change on the computer. */
export interface DesktopHooks {
  setOpenAtLogin: (on: boolean) => void;
}

/** Far beyond any household's backup; a bigger file isn't one. */
const MAX_RESTORE_BYTES = 1024 * 1024 * 1024;

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function createApp({ db, repos, bankSync, reports, alerts, gmail, ai, chat, receipts, ofx, shopLocal, appUrl, demo = false, backups, maxRestoreBytes = MAX_RESTORE_BYTES, about, desktop, notifies = false }: AppDeps): Hono {
  const app = new Hono();

  /** What the demo answers to anything that would change the real setup (keys, bank, email). */
  const notInDemo = { code: 'demo', message: "Not available in the demo — it uses made-up data. Turn demo mode off to set up your own." } as const;

  app.use('/api/*', async (c, next) => {
    // The node server derives the URL from the Host header, so this is the Host check.
    const url = new URL(c.req.url);
    const fetchSite = c.req.header('sec-fetch-site');
    // Google's redirect back after consent is, by nature, a cross-site navigation. That one route
    // is protected instead by a one-time state bound to a PKCE verifier held only in memory here.
    const crossSiteAllowed = url.pathname === GMAIL_CALLBACK_PATH;
    const crossSite = fetchSite !== undefined && fetchSite !== 'same-origin' && fetchSite !== 'none';
    if (!LOCAL_HOSTS.has(url.hostname) || (crossSite && !crossSiteAllowed)) {
      return c.json({ code: 'forbidden', message: 'This API only serves the local Budget Calendar app.' }, 403);
    }
    c.header('Cache-Control', 'no-store');
    await next();
  });

  app.get('/api/health', async (c) => {
    await db.query('SELECT 1');
    return c.json({ ok: true });
  });
  // A one-line picture of the data for agent-status.sh (counts only — never names, amounts or text).
  app.get('/api/status', async (c) => {
    const { rows } = await db.query<{ accounts: number; transactions: number; rules: number; last_sync: string | null; last_sync_status: string | null }>(
      `SELECT (SELECT count(*)::integer FROM accounts) AS accounts,
              (SELECT count(*)::integer FROM transactions) AS transactions,
              (SELECT count(*)::integer FROM recurring_rules) AS rules,
              (SELECT to_char(started_at, 'YYYY-MM-DD HH24:MI') FROM simplefin_sync_runs ORDER BY id DESC LIMIT 1) AS last_sync,
              (SELECT status FROM simplefin_sync_runs ORDER BY id DESC LIMIT 1) AS last_sync_status`,
    );
    const row = rows[0]!;
    return c.json({
      database: db.kind,
      accounts: row.accounts,
      transactions: row.transactions,
      rules: row.rules,
      lastSync: row.last_sync ? { at: row.last_sync, status: row.last_sync_status } : null,
    });
  });

  app.post('/api/rpc/:method', async (c) => {
    const method = c.req.param('method') as keyof RepoApi;
    if (!Object.hasOwn(rpcArgs, method)) {
      return c.json({ code: 'unknown-method', message: `Unknown method "${method}".` }, 404);
    }
    const body: unknown = await c.req.json().catch(() => null);
    const args = rpcArgs[method].parse((body as { args?: unknown } | null)?.args ?? []) as unknown[];
    // null is the wire encoding of undefined (see src/db/http.ts).
    const handler = repos[method] as (...handlerArgs: unknown[]) => Promise<unknown>;
    const result = await handler(...args.map((arg) => (arg === null ? undefined : arg)));
    return c.json({ result: result ?? null });
  });

  // Settings › Your data: backups of the built-in database (only the database — nothing from .env). Never in the demo.
  // Settings › About: the version and where the data is; diagnostics a person can share (no secrets, names, amounts or bank text).
  app.get('/api/about', (c) =>
    c.json({
      version: APP_VERSION,
      database: db.kind === 'postgres' ? 'postgres' : 'built-in',
      demo,
      ...(about && !demo && { folder: about.folder }),
    }),
  );
  app.get('/api/diagnostics', async (c) => {
    if (demo) return c.json(notInDemo, 403);
    const [bank, aiStatus, shop] = await Promise.all([bankSync.status(), reports.status(), shopLocal.status()]);
    const report = await diagnosticsReport(
      db,
      {
        database: db.kind === 'postgres' ? 'postgres' : 'built-in',
        connected: { bank: bank.connected, ai: aiStatus.configured, aiService: aiStatus.serviceName, email: gmail.status().connected, shopLocalSearch: shop.searchReady },
      },
      about?.log,
    );
    return c.json({ report });
  });

  // The installed desktop app: open it at login (Settings › General) — saved, and told to the computer at once.
  app.get('/api/desktop', async (c) =>
    c.json({ ...(desktop && !demo ? { desktop: true, openAtLogin: await openAtLogin(db) } : { desktop: false }), notifications: notifies && !demo }),
  );
  app.post('/api/desktop', async (c) => {
    if (demo) return c.json(notInDemo, 403);
    if (!desktop) return c.json({ code: 'not-desktop', message: 'Only the desktop app opens at login.' }, 409);
    const { openAtLogin: on } = desktopRequest.parse(await c.req.json().catch(() => null));
    await saveOpenAtLogin(db, on);
    desktop.setOpenAtLogin(on);
    return c.json({ desktop: true, openAtLogin: on, notifications: notifies });
  });

  // The notice under the header: what has stopped working, each with the Settings section that fixes it.
  // Hit on every page load and window focus, so it only reads (server/attention.ts). The demo has no bank, email or jobs.
  const attention = createAttention({ repos, alerts, bankSync, ai, backups });
  app.get('/api/attention', async (c) => c.json({ problems: demo ? [] : await attention.problems() }));

  app.get('/api/backup/status', (c) =>
    c.json(backups && !demo ? backups.status() : { supported: false, reason: demo ? 'The demo’s made-up data isn’t backed up.' : 'Backups aren’t available here.' }),
  );
  app.get('/api/backup', async (c) => {
    if (demo || !backups) return c.json(notInDemo, 403);
    const { bytes, fileName } = await backups.download();
    return c.body(bytes, 200, { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="${fileName}"` });
  });
  app.post(
    '/api/backup/restore',
    bodyLimit({ maxSize: maxRestoreBytes, onError: (c) => c.json({ code: 'too-large', message: 'That file is too big to be a Budget Calendar backup.' }, 413) }),
    async (c) => {
      if (demo || !backups) return c.json(notInDemo, 403);
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      if (bytes.length === 0) return c.json({ code: 'empty', message: 'That file is empty.' }, 400);
      return c.json(await backups.restore(bytes));
    },
  );

  app.get('/api/simplefin/status', async (c) => c.json(await bankSync.status()));
  // Settings › Bank: connect claims the setup token at once (one request; only the access URL is kept), never in the demo.
  app.post('/api/simplefin/connection', async (c) => {
    if (demo) return c.json(notInDemo, 403);
    const { token } = simplefinConnectRequest.parse(await c.req.json().catch(() => null));
    await bankSync.connect(token);
    return c.json(await bankSync.status());
  });
  app.post('/api/simplefin/connection/remove', async (c) => {
    if (demo) return c.json(notInDemo, 403);
    bankSync.disconnect();
    return c.json(await bankSync.status());
  });

  app.get('/api/simplefin/accounts', async (c) =>
    c.json(await bankSync.fetchPreview(new URL(c.req.url).searchParams)),
  );

  app.post('/api/simplefin/sync', async (c) => {
    const { choices } = syncRequest.parse(await c.req.json().catch(() => null));
    return c.json(await bankSync.syncFetched(choices));
  });

  app.get('/api/ai/status', async (c) => c.json(await reports.status()));
  app.get('/api/ai/models', async (c) => c.json(await ai.listModels()));
  // The editable prompts' built-in text and the rules always added (Settings › AI › Prompts).
  app.get('/api/ai/prompts', async (c) => c.json(promptsConfig(await repos.getAiPrompts())));
  // Only real edits are kept: blank, or the built-in text itself, means the built-in prompt.
  app.post('/api/ai/prompts', async (c) => {
    const { prompts } = aiPromptsRequest.parse(await c.req.json().catch(() => null));
    const saved = editedPrompts(prompts, promptsConfig({}).prompts) ?? {};
    await repos.saveAiPrompts(saved);
    return c.json({ saved });
  });

  // Settings › AI connection: which service, and its key (written to .env, never returned).
  app.post('/api/ai/connection', async (c) => {
    if (demo || !ai.editable) return c.json(notInDemo, 403);
    return c.json(await ai.saveConnection(aiConnectionRequest.parse(await c.req.json().catch(() => null))));
  });
  app.post('/api/ai/connection/remove', async (c) => {
    if (demo || !ai.editable) return c.json(notInDemo, 403);
    return c.json({ status: await ai.removeConnection(aiConnectionRemoveRequest.parse(await c.req.json().catch(() => null)).provider) });
  });

  // History from a bank's OFX export: previewed first (nothing written), then imported into the accounts chosen.
  app.post('/api/import/ofx/preview', async (c) => c.json(await ofx.preview(ofxPreviewRequest.parse(await c.req.json().catch(() => null)).text)));
  app.post('/api/import/ofx/commit', async (c) => {
    const { text, choices, fileName } = ofxCommitRequest.parse(await c.req.json().catch(() => null));
    return c.json(await ofx.commit(text, choices, fileName ?? undefined));
  });
  app.get('/api/import/batches', async (c) => c.json({ batches: await ofx.batches() }));
  app.post('/api/import/batches/remove', async (c) => c.json(await ofx.removeBatches(removeBatchesRequest.parse(await c.req.json().catch(() => null)).ids)));

  // Receipts from the synced folder. Listing is free; a check reads only pictures not seen before.
  app.get('/api/receipts', async (c) => c.json(await receipts.overview()));
  // Receipts › Add receipts: up to MAX_UPLOAD_PICTURES JPEGs (the page converts whatever was dropped), never in the demo.
  app.post(
    '/api/receipts/upload',
    bodyLimit({ maxSize: Math.ceil((MAX_UPLOAD_PICTURES * MAX_UPLOAD_BYTES * 4) / 3) + 1024 * 1024, onError: (c) => c.json({ code: 'too-large', message: 'That’s too much at once. Add fewer pictures.' }, 413) }),
    async (c) => {
      if (demo) return c.json(notInDemo, 403);
      const { pictures } = receiptUploadRequest.parse(await c.req.json().catch(() => null));
      const result = await receipts.upload(
        pictures.map((picture) => ({ name: picture.name, bytes: new Uint8Array(Buffer.from(picture.jpeg, 'base64')), ...(picture.hash && { hash: picture.hash }) })),
      );
      return c.json({ ...result, overview: await receipts.overview() });
    },
  );
  app.post('/api/receipts/scan', async (c) => {
    await receipts.scan();
    return c.json(await receipts.overview());
  });
  app.get('/api/receipts/:id/image', async (c) => {
    const image = await receipts.image(receiptId.parse(c.req.param('id')));
    if (!image) return c.json({ code: 'not-found', message: 'That receipt has no picture.' }, 404);
    const bytes = new Uint8Array(image);
    // Photos are stored as JPEG; the demo's receipts are drawn as SVG. Either way the picture runs nothing.
    const svg = new TextDecoder().decode(bytes.subarray(0, 5)) === '<svg ';
    return c.body(bytes, 200, { 'Content-Type': svg ? 'image/svg+xml' : 'image/jpeg', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
  });
  app.get('/api/receipts/:id/candidates', async (c) => c.json({ candidates: await receipts.candidates(receiptId.parse(c.req.param('id'))) }));
  app.post('/api/receipts/:id/retry', async (c) => c.json(await receipts.retry(receiptId.parse(c.req.param('id')))));
  app.post('/api/receipts/:id/link', async (c) => {
    const { transactionId } = receiptLinkRequest.parse(await c.req.json().catch(() => null));
    return c.json(await receipts.link(receiptId.parse(c.req.param('id')), transactionId));
  });
  app.post('/api/receipts/:id/hide', async (c) => {
    await receipts.hide(receiptId.parse(c.req.param('id')));
    return c.json({ hidden: true });
  });
  // Amazon's order history, read in the page: previewed (nothing written), imported as receipts, undone per import. Never in the demo.
  const amazonBody = bodyLimit({ maxSize: 40 * 1024 * 1024, onError: (c) => c.json({ code: 'too-large', message: 'That file is too big to import at once.' }, 413) });
  app.get('/api/import/amazon', async (c) => c.json({ imports: await receipts.amazon.imports() }));
  app.post('/api/import/amazon/preview', amazonBody, async (c) => {
    if (demo) return c.json(notInDemo, 403);
    return c.json(await receipts.amazon.preview(amazonImportRequest.parse(await c.req.json().catch(() => null)).shipments));
  });
  app.post('/api/import/amazon/commit', amazonBody, async (c) => {
    if (demo) return c.json(notInDemo, 403);
    const { shipments, fileName } = amazonImportRequest.parse(await c.req.json().catch(() => null));
    return c.json(await receipts.amazon.commit(shipments, fileName ?? undefined));
  });
  app.post('/api/import/amazon/remove', async (c) => {
    if (demo) return c.json(notInDemo, 403);
    return c.json(await receipts.amazon.remove(amazonRemoveRequest.parse(await c.req.json().catch(() => null)).ids));
  });

  // Shop Local: what it's doing (free to read), and what the user asks for. Lookups reach OpenStreetMap and the web — never from the demo.
  app.get('/api/shop-local', async (c) => c.json(await shopLocal.status()));
  app.post('/api/shop-local/locate', async (c) => {
    if (demo) return c.json(notInDemo, 403);
    return c.json({ area: await shopLocal.locate(shopLocalLocateRequest.parse(await c.req.json().catch(() => null)).query) });
  });
  app.post('/api/shop-local/stores/refresh', async (c) => {
    if (demo) return c.json(notInDemo, 403);
    await shopLocal.refreshStores();
    return c.json(await shopLocal.status());
  });
  app.post('/api/shop-local/run', async (c) => {
    if (demo) return c.json(notInDemo, 403);
    const run = await shopLocal.runDue();
    return c.json({ ...(await shopLocal.status()), run });
  });
  app.get('/api/shop-local/products/:id', async (c) => c.json(await shopLocal.listings(productId.parse(c.req.param('id')))));
  app.get('/api/shop-local/businesses', async (c) => c.json({ businesses: await shopLocal.businesses() }));
  // The local shopping list and the user's say on recommendations (nothing here looks anything up).
  const body = async (c: { req: { json: () => Promise<unknown> } }) => c.req.json().catch(() => null);
  app.get('/api/shop-local/list', async (c) => c.json(await shopLocal.list()));
  app.get('/api/shop-local/coming-up', async (c) => c.json({ deals: await shopLocal.comingUp() }));
  app.post('/api/shop-local/list', async (c) => {
    await shopLocal.addToList(shoppingAddRequest.parse(await body(c)).productId);
    return c.json(await shopLocal.list());
  });
  app.post('/api/shop-local/list/:id/bought', async (c) => {
    await shopLocal.markBought(productId.parse(c.req.param('id')), shoppingBoughtRequest.parse(await body(c)).storeId);
    return c.json(await shopLocal.list());
  });
  app.post('/api/shop-local/list/:id/remove', async (c) => {
    await shopLocal.removeFromList(productId.parse(c.req.param('id')));
    return c.json(await shopLocal.list());
  });
  app.post('/api/shop-local/list/:id/answer', async (c) => {
    const { transactionId, yes, storeId } = shoppingAnswerRequest.parse(await body(c));
    await shopLocal.answer(productId.parse(c.req.param('id')), transactionId, yes, storeId);
    return c.json(await shopLocal.list());
  });
  app.post('/api/shop-local/products/:id/feedback', async (c) => {
    await shopLocal.feedback(productId.parse(c.req.param('id')), productFeedbackRequest.parse(await body(c)));
    return c.json({ saved: true });
  });
  app.post('/api/shop-local/listings/:id/flag', async (c) => {
    await shopLocal.flagListing(productId.parse(c.req.param('id')), listingFlagRequest.parse(await body(c)).flagged);
    return c.json({ saved: true });
  });
  app.get('/api/shop-local/trend', async (c) => c.json({ months: await shopLocal.trend(12) }));
  app.get('/api/shop-local/summary', async (c) => {
    const query = new URL(c.req.url).searchParams;
    const { from, to } = shopLocalPeriod.parse({ from: query.get('from'), to: query.get('to') });
    return c.json(await shopLocal.summary(from, to));
  });
  app.post('/api/shop-local/stores/:id/ownership', async (c) => {
    if (demo) return c.json(notInDemo, 403);
    await shopLocal.setOwnership(productId.parse(c.req.param('id')), storeOwnershipRequest.parse(await c.req.json().catch(() => null)).ownership);
    return c.json({ saved: true });
  });
  app.post('/api/shop-local/research/:id', async (c) => {
    if (demo) return c.json(notInDemo, 403);
    await shopLocal.request(productId.parse(c.req.param('id')));
    return c.json(await shopLocal.status());
  });

  // Products from receipt lines: the user's corrections (never a model call).
  app.post('/api/receipts/:id/lines/:line/split', async (c) => {
    const id = await receipts.products.split(receiptId.parse(c.req.param('id')), receiptLine.parse(c.req.param('line')));
    return c.json({ productId: id });
  });
  app.post('/api/products/:id', async (c) => {
    await receipts.products.update(productId.parse(c.req.param('id')), productChangesRequest.parse(await c.req.json().catch(() => null)));
    return c.json({ updated: true });
  });
  app.post('/api/products/:id/merge', async (c) => {
    const { into } = productMergeRequest.parse(await c.req.json().catch(() => null));
    await receipts.products.merge(productId.parse(c.req.param('id')), into);
    return c.json({ merged: true });
  });

  // The finance chat. Reading never calls the model; only posting a question does.
  // Cal's picture: the owner's photo and clips, stored here and served as what they are — never run, never sniffed.
  const cal = createCalMedia({ db });
  const slotOf = (raw: string) => {
    if (!isCalSlot(raw)) throw new CalMediaRefused(404, 'There is no such picture slot.');
    return raw;
  };
  app.get('/api/cal/media', async (c) => c.json({ media: await cal.list() }));
  // Cal around the app: the calendar's greeting (kept for the day) and the next celebration — worked out by code, never a model.
  const calToday = createCalToday({ db, repos });
  app.get('/api/cal/today', async (c) => c.json(await calToday.get()));
  app.post('/api/cal/celebrations/seen', async (c) => {
    await calToday.seen(celebrationSeenRequest.parse(await c.req.json().catch(() => null)).key);
    return c.json({ ok: true });
  });
  app.post('/api/cal/media/remove-all', async (c) => {
    if (demo) return c.json(notInDemo, 403);
    return c.json({ media: await cal.removeAll() });
  });
  app.get('/api/cal/media/:slot', async (c) => {
    const media = await cal.get(slotOf(c.req.param('slot')));
    if (!media) return c.json({ code: 'not-found', message: 'Nothing has been uploaded there.' }, 404);
    const headers = { 'Content-Type': media.mime, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'Accept-Ranges': 'bytes' };
    // Safari plays a video only from byte ranges.
    const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header('range') ?? '');
    const size = media.bytes.length;
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start >= size || start > end) return c.body(null, 416, { 'Content-Range': `bytes */${size}` });
      return c.body(media.bytes.subarray(start, end + 1), 206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}` });
    }
    return c.body(media.bytes, 200, headers);
  });
  app.post(
    '/api/cal/media/:slot',
    bodyLimit({ maxSize: Math.max(MAX_PHOTO_BYTES, MAX_CLIP_BYTES), onError: (c) => c.json({ code: 'too-large', message: 'That file is too big for the chat’s picture.' }, 413) }),
    async (c) => {
      if (demo) return c.json(notInDemo, 403);
      const slot = slotOf(c.req.param('slot'));
      return c.json({ media: await cal.put(slot, new Uint8Array(await c.req.arrayBuffer())) });
    },
  );
  app.post('/api/cal/media/:slot/remove', async (c) => {
    if (demo) return c.json(notInDemo, 403);
    return c.json({ media: await cal.remove(slotOf(c.req.param('slot'))) });
  });

  app.get('/api/ai/chat', async (c) => c.json({ conversations: await chat.list() }));
  app.get('/api/ai/chat/suggestions', async (c) => c.json({ questions: await chat.suggestions() }));
  app.post('/api/ai/chat', async (c) => c.json(await chat.create(), 201));
  app.get('/api/ai/chat/config', async (c) => c.json(await chat.config()));
  app.get('/api/ai/chat/:id', async (c) => c.json(await chat.get(chatId.parse(c.req.param('id')))));
  app.post('/api/ai/chat/:id/messages', async (c) => {
    const { text } = chatMessageRequest.parse(await c.req.json().catch(() => null));
    return c.json(await chat.send(chatId.parse(c.req.param('id')), text), 202);
  });
  app.delete('/api/ai/chat/:id', async (c) => {
    await chat.remove(chatId.parse(c.req.param('id')));
    return c.json({ deleted: true });
  });

  const periodOf = (url: string) => {
    const query = new URL(url).searchParams;
    return reportRequest.parse({ periodStart: query.get('periodStart'), periodEnd: query.get('periodEnd'), accountIds: query.get('accountIds') });
  };

  app.get('/api/ai/summary', async (c) => {
    const { periodStart, periodEnd, accountIds } = periodOf(c.req.url);
    return c.json(await reports.aggregatesFor(periodStart, periodEnd, accountIds ?? undefined));
  });

  app.get('/api/ai/reports/latest', async (c) => {
    const period = new URL(c.req.url).searchParams.has('periodStart') ? periodOf(c.req.url) : undefined;
    return c.json({ latest: await reports.latest(), latestCompleted: await reports.latestCompleted(period && { ...period, accountIds: period.accountIds ?? undefined }) });
  });

  app.post('/api/ai/reports', async (c) => {
    const { periodStart, periodEnd, accountIds } = reportRequest.parse(await c.req.json().catch(() => null));
    return c.json(await reports.start(periodStart, periodEnd, accountIds ?? undefined), 202);
  });

  app.post('/api/ai/apply-categories', async (c) => c.json(await reports.applyCategories()));

  app.post('/api/ai/corrections', async (c) => {
    const { transactionId, merchant, category, sameAmount } = correctionRequest.parse(await c.req.json().catch(() => null));
    return c.json(await reports.correct(transactionId, merchant, category, { sameAmount }));
  });

  app.get('/api/alerts/status', async (c) => c.json(await alerts.status()));
  app.get('/api/alerts/preview', async (c) => c.json(await alerts.preview()));
  app.post('/api/alerts/test', async (c) => c.json(await alerts.sendTest(testEmailRequest.parse((await c.req.json().catch(() => null)) ?? {}))));
  app.post('/api/alerts/budget-test', async (c) => c.json(await alerts.sendBudgetTest(budgetTestRequest.parse(await c.req.json().catch(() => null)).budgetId)));
  app.post('/api/alerts/gmail/start', async (c) => c.json({ url: gmail.startAuth(gmailStartRequest.parse((await c.req.json().catch(() => null)) ?? {})) }));
  app.post('/api/alerts/gmail/app-password', async (c) => {
    if (demo) return c.json(notInDemo, 403);
    const { address, appPassword } = gmailAppPasswordRequest.parse(await c.req.json().catch(() => null));
    return c.json({ gmail: await gmail.saveAppPassword(address, appPassword) });
  });
  app.post('/api/alerts/gmail/disconnect', async (c) => {
    await gmail.disconnect();
    return c.json({ ok: true });
  });

  // Where Google sends the browser after the consent screen. Always ends by returning the
  // user to the app — in demo mode if it started there. The outcome travels as a short code the
  // app turns into its own words: never free text, which a crafted link could use to put
  // arbitrary words on the page.
  app.get(GMAIL_CALLBACK_PATH, async (c) => {
    const query = new URL(c.req.url).searchParams;
    const state = query.get('state');
    const demo = gmail.startedInDemo(state);
    const back = (outcome: 'connected' | 'error', reason?: string) =>
      c.redirect(`${appUrl}/?gmail=${outcome}${reason ? `&reason=${encodeURIComponent(reason)}` : ''}${demo ? '&demo' : ''}`);
    const code = query.get('code');
    if (query.get('error') || !code || !state) {
      gmail.cancelAuth(state);
      return back('error', query.get('error') === 'access_denied' ? 'denied' : 'incomplete');
    }
    try {
      await gmail.completeAuth(code, state);
      return back('connected');
    } catch (error) {
      return back('error', error instanceof GmailError ? error.code : 'failed');
    }
  });

  app.onError((error, c) => {
    if (error instanceof ZodError) {
      const issue = error.issues[0];
      const where = issue?.path.length ? ` at ${issue.path.join('.')}` : '';
      // A message written for people (validation.ts: a capital, a full stop — "Give Cal a name.") is shown as is;
      // zod's own words and notes like "not base64", with the field path, go to the log only.
      const forPeople = issue && /^[A-Z].*[.!?)]$/.test(issue.message) ? issue.message : null;
      if (!forPeople) console.warn(`[api] refused input${where}: ${issue?.message ?? 'bad input'}`);
      return c.json({ code: 'invalid-request', message: forPeople ?? 'Something in that couldn’t be used. Check what you entered and try again.' }, 400);
    }
    if (error instanceof SimplefinError) {
      return c.json({ code: error.code, message: error.message }, error.status as 400);
    }
    if (error instanceof AiError) {
      const status = error.code === 'not-found' ? 404 : error.code === 'busy' ? 409 : error.code === 'not-configured' || error.code === 'no-data' ? 400 : 502;
      return c.json({ code: error.code, message: error.message }, status);
    }
    if (error instanceof GmailError) {
      const status = error.code === 'not-configured' || error.code === 'not-connected' ? 400 : 502;
      return c.json({ code: error.code, message: error.message }, status);
    }
    if (error instanceof OfxError) return c.json({ code: 'bad-file', message: error.message }, 400);
    if (error instanceof BackupRefused) return c.json({ code: 'backup-refused', message: error.message }, error.status);
    if (error instanceof ReceiptUploadRefused) return c.json({ code: 'upload-refused', message: error.message }, error.status);
    if (error instanceof ProductRefused) return c.json({ code: 'product-refused', message: error.message }, error.status);
    if (error instanceof ShopLocalRefused) return c.json({ code: 'shop-local-refused', message: error.message }, error.status);
    if (error instanceof CalMediaRefused) return c.json({ code: 'cal-media-refused', message: error.message }, error.status);
    if (error instanceof ConflictError) return c.json({ code: 'conflict', message: error.message }, 409);
    // Postgres constraint violations (FK to a deleted account, duplicate import hash, …).
    const pgCode = (error as { code?: unknown }).code;
    if (typeof pgCode === 'string' && pgCode.startsWith('23')) {
      return c.json({ code: 'constraint', message: 'That change conflicts with existing data.' }, 409);
    }
    // Never echo unknown errors: they may embed credentials or SQL.
    console.error('[api] unhandled error:', error instanceof Error ? error.stack : error);
    return c.json(
      { code: 'internal', message: 'Something went wrong. Try again — if it keeps happening, Settings › About › Copy diagnostics makes a report to send to whoever set this up.' },
      500,
    );
  });

  return app;
}
