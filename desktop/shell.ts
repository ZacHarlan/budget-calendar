/**
 * The desktop app's decisions, apart from Electron so they can be tested:
 * which addresses stay in the window, what may open outside, when to start
 * hidden, whether this copy registers itself to open at login, and what the
 * menu-bar/tray says.
 */
import type { SyncNowOutcome } from '../server/jobs';

/** An address the window shows itself: the app's own (any path on its origin). */
export function isAppAddress(url: string, appUrl: string): boolean {
  try {
    return new URL(url).origin === new URL(appUrl).origin;
  } catch {
    return false;
  }
}

/** What may be handed to the computer's browser or mail app: web pages and email only, never a file or a custom scheme. */
export function canOpenOutside(url: string): boolean {
  try {
    return ['http:', 'https:', 'mailto:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

/** Opened at login (or asked to start hidden): only the menu-bar/tray icon, no window. */
export function startsHidden(argv: readonly string[], wasOpenedAtLogin: boolean): boolean {
  return wasOpenedAtLogin || argv.includes('--hidden');
}

/**
 * Only the installed app, on its own per-user folder, tells the computer to
 * open it at login — never a development run, and never a copy pointed at
 * another folder (BUDGET_HOME: a test or a second copy).
 */
export function managesLoginItem({ packaged, home }: { packaged: boolean; home: 'BUDGET_HOME' | 'checkout' | 'user' }): boolean {
  return packaged && home === 'user';
}

/**
 * Whether this copy looks for updates (GitHub Releases, electron-updater):
 * only the installed app on its own folder, built for a release (it knows
 * where to look), and on a Mac only when signed — an unsigned Mac app can't
 * install an update, so it wouldn't download one either.
 */
export function updatesEnabled({
  packaged,
  home,
  hasFeed,
  platform,
  allowed,
}: {
  packaged: boolean;
  home: 'BUDGET_HOME' | 'checkout' | 'user';
  hasFeed: boolean;
  platform: string;
  /** What the build said (electron-builder.config.mjs → package.json's budgetCalendar.updates). */
  allowed: { mac?: boolean; win?: boolean } | undefined;
}): boolean {
  if (!packaged || home !== 'user' || !hasFeed) return false;
  if (platform === 'darwin') return allowed?.mac === true;
  if (platform === 'win32') return allowed?.win === true;
  return false;
}

/**
 * Quitting, in order: the server finishes first (paid-for AI work, the
 * database) — startServer's close — then the app quits for real, or the
 * update installs. Electron asks "may I quit?" before-quit; until the server
 * has finished the answer is no (held), then yes. `close` waits for a start
 * still under way, so quitting mid-start doesn't skip it.
 */
export function createLifecycle({ close, quit, install }: { close: () => Promise<void>; quit: () => void; install: () => void }) {
  let state: 'running' | 'stopping' | 'stopped' = 'running';
  let stopping: Promise<void> | null = null;
  const stop = () =>
    (stopping ??= close()
      .catch(() => undefined)
      .then(() => {
        state = 'stopped';
      }));
  return {
    /** Shutting down (or done): nothing new should start, like a Sync now. */
    get stopping(): boolean {
      return state !== 'running';
    },
    /** Electron's before-quit: true lets the quit go on; false holds it while the server finishes, then quits again. */
    beforeQuit(): boolean {
      if (state === 'stopped') return true;
      if (state === 'running') {
        state = 'stopping';
        void stop().then(() => quit());
      }
      return false;
    },
    /** Restart to update: the server finishes first — the installer would otherwise end the app mid-save. */
    async restartToUpdate(): Promise<void> {
      state = state === 'stopped' ? 'stopped' : 'stopping';
      await stop();
      install();
    },
  };
}

export const TRAY = { tooltip: 'Budget Calendar', open: 'Open Budget Calendar', sync: 'Sync now', syncing: 'Syncing…', quit: 'Quit Budget Calendar' } as const;

export const updateReadyNotice = (version: string) => `Version ${version} is ready. It installs when you quit — or now, from Restart to update in the menu.`;
export const restartLabel = (version: string) => `Restart to update to ${version}`;

/** The notice after Sync now. */
export function syncNotice(outcome: SyncNowOutcome): string {
  if (!outcome.ok) return outcome.message;
  if (outcome.imported === 0) return 'Synced — nothing new.';
  return `Synced — ${outcome.imported} new ${outcome.imported === 1 ? 'transaction' : 'transactions'}.`;
}

/** Why it couldn't start, for a dialog: the server's words (written for people), and where the log is. */
export function startProblem(message: string, logsFolder: string): string {
  return `${message}\n\nDetails are in the log, in ${logsFolder}.`;
}

/**
 * Cal's photo as the menu-bar/tray picture (a round crop): its version when
 * Cal is shown around the app and there is a photo; null for the calendar
 * page.
 */
export function trayPhotoVersion({ around, media }: { around: boolean; media: { slot: string; version: string }[] }): string | null {
  if (!around) return null;
  return media.find((item) => item.slot === 'photo')?.version ?? null;
}
