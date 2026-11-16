import os from 'node:os';
import type { Queryable } from './db/client';
import { appliedMigrations } from './db/migrate';
import { type FileLog, scrub } from './log';
import { APP_VERSION } from './version';

/**
 * Settings › About › Copy diagnostics: a short report a person can paste to
 * whoever helps them — the version, the system, the database, which
 * services are connected (yes or no only), how the last bank sync and daily
 * email went, and the latest problems from the log. Never a key, an
 * address with credentials, an account name, an amount, bank text or the
 * home folder: only facts the code states itself, and log lines scrubbed.
 */
export interface DiagnosticsFacts {
  database: 'built-in' | 'postgres';
  connected: { bank: boolean; ai: boolean; aiService: string; email: boolean; shopLocalSearch: boolean };
}

const SYSTEMS: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };
const minute = (iso: string) => iso.replace('T', ' ').slice(0, 16);

export async function diagnosticsReport(db: Queryable, facts: DiagnosticsFacts, log: FileLog | undefined): Promise<string> {
  const [migrations, sync, email] = await Promise.all([
    appliedMigrations(db),
    db.query<{ status: string; at: string; imported: number; message: string | null }>(
      `SELECT status, to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI') AS at, imported, message FROM simplefin_sync_runs ORDER BY id DESC LIMIT 1`,
    ),
    db.query<{ status: string; run_date: string; message: string | null }>(`SELECT status, run_date::text, message FROM alert_runs WHERE trigger = 'scheduled' ORDER BY id DESC LIMIT 1`),
  ]);
  const yes = (on: boolean) => (on ? 'yes' : 'no');
  const { connected } = facts;
  const lastSync = sync.rows[0];
  const lastEmail = email.rows[0];
  const problems = log?.recentProblems(10) ?? [];
  return [
    `Budget Calendar ${APP_VERSION}`,
    `System: ${SYSTEMS[process.platform] ?? process.platform} (${os.release()}, ${process.arch}) · Node ${process.versions.node}`,
    `Database: ${facts.database === 'built-in' ? 'built in' : 'a Postgres server'} · ${migrations.length} updates applied${migrations.length > 0 ? `, latest ${migrations.at(-1)!.replace(/\.sql$/, '')}` : ''}`,
    `Connected: bank ${yes(connected.bank)} · AI ${connected.ai ? `yes (${connected.aiService})` : 'no'} · email ${yes(connected.email)} · Shop Local web search ${yes(connected.shopLocalSearch)}`,
    `Last bank sync: ${lastSync ? `${lastSync.status}, ${minute(lastSync.at)} UTC${lastSync.status === 'error' && lastSync.message ? ` — ${scrub(lastSync.message)}` : ''}` : 'never'}`,
    `Last daily email: ${lastEmail ? `${lastEmail.status}, ${lastEmail.run_date}${lastEmail.status === 'error' && lastEmail.message ? ` — ${scrub(lastEmail.message)}` : ''}` : 'never'}`,
    'Recent problems (newest last):',
    ...(problems.length > 0 ? problems.map((problem) => `  ${minute(problem.at)} UTC ${problem.text}`) : ['  none']),
  ].join('\n');
}
