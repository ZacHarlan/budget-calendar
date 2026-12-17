import type { AttentionProblem } from '../src/types';
import { DEFAULT_ALERT_SETTINGS } from '../src/services/alerts';
import type { AiProvider } from './ai/models';
import type { AlertService } from './alerts/alertService';
import { type Backups, STALE_AFTER_DAYS } from './backup';
import type { BankSync } from './bankSync';
import type { Repos } from './repos';

/**
 * What has stopped working, for the notice under the header (GET
 * /api/attention): the daily email failing, the AI service turning its key
 * down, the bank saying a connection needs attention (or a sync failing), and
 * backups not being made. Asked on every page load and window focus, so it
 * only READS what the app already knows — the last email run, the last model
 * call, the last bank sync, the backups folder. It never calls the model,
 * SimpleFIN, Gmail or anything else outside.
 *
 * Every message is plain words that end with what to do; the button beside it
 * opens the Settings section named by `section`.
 */

interface AttentionDeps {
  repos: Repos;
  alerts: AlertService;
  bankSync: BankSync;
  ai: AiProvider;
  /** Absent where there are none (the demo, tests that don't need them). */
  backups?: Backups;
}

/** The bank's own warnings, at most this many (each is already short). */
const MAX_BANK_WARNINGS = 3;

/** "Gmail didn't accept the app password. Create a new one at …" → its first sentence (no links, no steps written for elsewhere). */
export const firstSentence = (text: string): string => {
  const match = /^.*?[.!?](?=\s|$)/.exec(text.trim());
  return (match ? match[0] : text.trim()).trim();
};

const capitalized = (text: string) => `${text[0]!.toUpperCase()}${text.slice(1)}`;

export function createAttention({ repos, alerts, bankSync, ai, backups }: AttentionDeps) {
  async function email(): Promise<AttentionProblem | null> {
    const [status, settings] = await Promise.all([alerts.status(), repos.getSettings()]);
    const enabled = { ...DEFAULT_ALERT_SETTINGS, ...settings.alerts }.enabled;
    // Only while the latest attempt (scheduled or a test) failed, and only while the email is meant to go out.
    if (!enabled || !status.gmail.connected || status.lastRun?.status !== 'error') return null;
    const reason = status.lastRun.message ? ` ${firstSentence(status.lastRun.message)}` : '';
    return {
      id: 'email',
      area: 'email',
      message: `The daily email couldn’t be sent.${reason} Check the email settings, then send a test email.`,
      section: 'email',
    };
  }

  function aiKey(): AttentionProblem | null {
    const service = ai.keyRefused();
    if (!service) return null;
    return {
      id: 'ai',
      area: 'ai',
      message: `${capitalized(service)} turned down the app’s key, so reports, the chat and reading receipts have stopped. Paste a new key in the AI settings.`,
      section: 'ai',
    };
  }

  async function bank(): Promise<AttentionProblem | null> {
    if (!bankSync.isConnected()) return null;
    const last = await bankSync.lastFinishedRun();
    if (!last) return null;
    if (last.status === 'error') {
      // SimpleFIN's messages are written for people and end with what to do.
      return {
        id: 'bank-error',
        area: 'bank',
        message: `The last bank sync didn’t work. ${last.message ?? 'Try Sync bank again in a few minutes.'}`,
        section: 'bank',
      };
    }
    const warnings = [...new Set(last.bankWarnings)].slice(0, MAX_BANK_WARNINGS);
    if (warnings.length === 0) return null;
    const said = warnings.map((warning) => `“${/[.!?]$/.test(warning) ? warning : `${warning}.`}”`).join(' ');
    return {
      id: 'bank-warning',
      area: 'bank',
      message: `Your bank connection says: ${said} Sign in to SimpleFIN Bridge and reconnect that bank, then sync again.`,
      section: 'bank',
    };
  }

  function backup(): AttentionProblem | null {
    const state = backups?.attention() ?? null;
    if (state === 'unsupported') {
      return {
        id: 'backup-unsupported',
        area: 'backup',
        message: 'Your data is in a Postgres server, so the app can’t back it up. Back it up with that server’s own tools (pg_dump).',
        section: 'data',
      };
    }
    if (state === 'stale') {
      return {
        id: 'backup-stale',
        area: 'backup',
        message: `Automatic backups haven’t worked for ${STALE_AFTER_DAYS} days or more. Save one now with Back up now in Your data.`,
        section: 'data',
      };
    }
    return null;
  }

  return {
    async problems(): Promise<AttentionProblem[]> {
      // One source failing to read never hides the others.
      const settle = async (source: () => AttentionProblem | null | Promise<AttentionProblem | null>) => {
        try {
          return await source();
        } catch (error) {
          console.warn(`[attention] a check failed: ${error instanceof Error ? error.message : String(error)}`);
          return null;
        }
      };
      const found = await Promise.all([settle(email), settle(aiKey), settle(bank), settle(backup)]);
      return found.filter((problem): problem is AttentionProblem => problem !== null);
    },
  };
}
