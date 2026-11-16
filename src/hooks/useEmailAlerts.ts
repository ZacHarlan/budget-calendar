import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Account, AlertRunOutcome, AlertSettings, AlertStatus, UnsavedAlertSettings } from '../types';
import { DEFAULT_ALERT_SETTINGS } from '../services/alerts';
import { disconnectGmail, getAlertStatus, saveGmailAppPassword, sendTestAlert, startGmailConnect } from '../services/dataService';
import { MAX_RECIPIENTS, parseAddressList } from '../services/emailAddress';
import { kindOf } from '../services/planForecast';
import { useAccounts } from './useAccounts';
import { leaveAppFor } from './navigation';

/**
 * Email alerts for the Settings modal: the Gmail connection, a test send,
 * and the accounts that can be watched. The server holds the grant and
 * does the sending; nothing here sees a token.
 */
export function useEmailAlerts(): {
  status: AlertStatus | null;
  error: string | null;
  busy: boolean;
  /**
   * Every account can be watched, in two groups: those that hold money (low
   * balance applies) and cards and loans (bills due and overdue only).
   */
  watchableAccounts: { holdsMoney: Account[]; owed: Account[] };
  /** Leaves the app for Google's consent screen; it returns to `/?gmail=…` (in demo mode, if it was). */
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  /** Reads the connection again (after .env was edited). */
  recheck: () => Promise<void>;
  /** Sends from this Gmail address with a Google app password from now on; true once saved. */
  saveAppPassword: (address: string, appPassword: string) => Promise<boolean>;
  /** Sends a test now — from the settings on screen when given; nothing is saved. */
  sendTest: (unsaved?: UnsavedAlertSettings) => Promise<AlertRunOutcome | null>;
} {
  const { accounts } = useAccounts();
  const [status, setStatus] = useState<AlertStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // State updates are asynchronous: a double click would pass a `busy` check twice. A ref cannot.
  const inFlight = useRef(false);

  const refresh = useCallback(async () => {
    try {
      setStatus(await getAlertStatus());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the email status.');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = useCallback(
    async <T,>(work: () => Promise<T>): Promise<T | null> => {
      if (inFlight.current) return null;
      inFlight.current = true;
      setBusy(true);
      setError(null);
      try {
        return await work();
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Something went wrong.');
        return null;
      } finally {
        inFlight.current = false;
        setBusy(false);
        void refresh();
      }
    },
    [refresh],
  );

  const watchableAccounts = useMemo(
    () => ({ holdsMoney: accounts.filter((a) => kindOf(a) === 'deposit'), owed: accounts.filter((a) => kindOf(a) === 'debt') }),
    [accounts],
  );

  return {
    status,
    error,
    busy,
    watchableAccounts,
    connect: async () => {
      const demo = new URLSearchParams(window.location.search).has('demo');
      const url = await run(() => startGmailConnect({ demo }));
      if (url) leaveAppFor(url);
    },
    disconnect: async () => {
      await run(disconnectGmail);
    },
    recheck: async () => {
      setError(null);
      await refresh();
    },
    sendTest: (unsaved) => run(() => sendTestAlert(unsaved)),
    saveAppPassword: async (address, appPassword) => (await run(() => saveGmailAppPassword(address, appPassword))) !== null,
  };
}

/** The Settings form's rules for alerts — no requests, unlike useEmailAlerts. */
export function useAlertFormRules(): {
  /** What a first-time setup starts from. */
  defaults: AlertSettings;
  /**
   * The Send to box read the way the server will: its addresses, or why it
   * can't be used (so the form never sends what the server would refuse).
   */
  readRecipients: (text: string) => { recipients: string[] } | { problem: string };
  /** How many people the alerts can go to. */
  maxRecipients: number;
} {
  return { defaults: DEFAULT_ALERT_SETTINGS, readRecipients, maxRecipients: MAX_RECIPIENTS };
}

function readRecipients(text: string): { recipients: string[] } | { problem: string } {
  const { addresses, invalid } = parseAddressList(text);
  if (invalid.length > 0) {
    return { problem: `${invalid.map((part) => `"${part}"`).join(', ')} ${invalid.length === 1 ? "isn't an email address" : "aren't email addresses"}.` };
  }
  if (addresses.length > MAX_RECIPIENTS) return { problem: `Send to at most ${MAX_RECIPIENTS} addresses.` };
  return { recipients: addresses };
}

/** What each outcome code from the Gmail sign-in means, in the app's own words. */
const RETURN_MESSAGES: Record<string, string> = {
  denied: 'Gmail access was not granted.',
  incomplete: 'Google did not complete the sign-in. Try Connect Gmail again.',
  'bad-state': 'That sign-in link is stale or was not started here. Start Connect Gmail again.',
  'no-refresh-token': 'Google did not grant lasting access. Try Connect Gmail again.',
  'no-address': 'Google did not share the email address to send from. Try Connect Gmail again.',
  'no-send-scope': 'Permission to send email was not granted. Try again and allow "Send email on your behalf".',
  'bad-client': 'Google refused this copy of the app’s sign-in setup. Use a Gmail app password instead.',
  'not-configured': 'Signing in with Google isn’t set up in this copy of the app. Use a Gmail app password instead.',
  network: 'Could not reach Google. Check the connection and try again.',
};

/**
 * Google's sign-in sends the browser back to `/?gmail=connected` or
 * `/?gmail=error&reason=<code>`. Read that once, then clean the address bar
 * so a reload doesn't repeat it. Only known codes become words — anything
 * else in the address is ignored, so a crafted link cannot put its own text
 * on the page.
 */
export function useGmailReturn(): { notice: { ok: boolean; message: string } | null; dismiss: () => void } {
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(() => {
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get('gmail');
    if (outcome === 'connected') return { ok: true, message: 'Gmail is connected. Turn on email alerts in Settings.' };
    if (outcome === 'error') return { ok: false, message: RETURN_MESSAGES[params.get('reason') ?? ''] ?? 'Connecting Gmail failed. Try again.' };
    return null;
  });

  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('gmail')) return;
    for (const key of ['gmail', 'reason', 'message']) url.searchParams.delete(key);
    // The full address, not a path: a path like "//…" would name another origin and throw.
    window.history.replaceState(window.history.state, '', url.href.replace(/[?&]demo=(?=&|$)/, (match) => match.slice(0, -1)));
  }, []);

  return { notice, dismiss: () => setNotice(null) };
}
