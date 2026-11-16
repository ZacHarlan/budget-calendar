import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import type { ISODate } from '../../src/types';
import type { AiProvider } from '../ai/models';
import { createChatService } from '../ai/chat/chatService';
import { createReportService } from '../ai/reportService';
import { createAlertService } from '../alerts/alertService';
import { createGmail } from '../alerts/gmail';
import { createApp } from '../app';
import { createBankSync } from '../bankSync';
import { migrate } from '../db/migrate';
import { createPgliteDb } from '../db/pglite';
import { createOfxImporter } from '../import/ofxImport';
import { createReceiptFolder } from '../receipts/receiptFolder';
import { createReceiptService } from '../receipts/receiptService';
import { createShopLocalService } from '../shopLocal/shopLocalService';
import { createRepos, type Repos } from '../repos';
import { seedDemo } from './seedDemo';

/**
 * The demo: the whole API over a made-up household (see demoData), in an
 * in-memory database of its own. Nothing here can touch the real one — or
 * the outside world on the household's behalf: bank sync and email are
 * wired to refuse (an empty .env of its own, and network calls that throw),
 * no scheduled jobs run, and the receipts folder is an empty one. The AI is
 * the real one, used only when asked (a chat question, Run analysis), so the
 * demo can show it.
 */

export interface DemoBackend {
  app: Hono;
  close(): Promise<void>;
}

const OFF_IN_DEMO = 'Not available in the demo — it uses made-up data. Turn demo mode off to use your own.';

export async function createDemoBackend({ today, appUrl, ai }: { today: ISODate; appUrl: string; ai: (repos: Repos) => AiProvider }): Promise<DemoBackend> {
  const db = createPgliteDb();
  await migrate(db);
  const repos = createRepos(db);
  await seedDemo(db, repos, today);

  const dir = mkdtempSync(join(tmpdir(), 'budget-demo-'));
  const envPath = join(dir, '.env');
  writeFileSync(envPath, '', { mode: 0o600 });
  mkdirSync(join(dir, 'Receipts'));
  const refuse = async (): Promise<never> => {
    throw new Error(OFF_IN_DEMO);
  };

  const provider = ai(repos);
  const reports = createReportService({ db, ai: provider });
  const chat = createChatService({ db, repos, ai: provider });
  const receipts = createReceiptService({ db, repos, ai: provider, folder: createReceiptFolder(join(dir, 'Receipts'), refuse, 'the demo (its receipts are made up)') });
  const bankSync = createBankSync({ db, repos, envPath, fetchImpl: refuse });
  const gmail = createGmail({ envPath, redirectUri: 'http://127.0.0.1/demo-has-no-email', fetchImpl: refuse, smtp: () => ({ sendMail: refuse }) });
  const ofx = createOfxImporter({ db, repos });
  // The demo looks nothing up: no map, no web search.
  const shopLocal = createShopLocalService({ db, repos, geocoder: { locate: refuse }, stores: { storesNear: refuse }, pages: { read: async () => ({ status: 'refused' }) }, productSearch: () => null });
  // It sends nothing, but its preview shows what would go out.
  const alerts = createAlertService({ db, repos, gmail, appUrl, localDeals: (today) => shopLocal.dealsForEmail(today) });
  const app = createApp({ db, repos, bankSync, reports, alerts, gmail, ai: provider, chat, receipts, ofx, shopLocal, appUrl, demo: true });

  return {
    app,
    close: async () => {
      await Promise.allSettled([reports.whenIdle(), chat.whenIdle(), receipts.whenIdle()]);
      await db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
