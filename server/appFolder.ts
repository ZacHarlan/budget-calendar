import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

/**
 * Where an installed Budget Calendar keeps everything of the person using it
 * — settings and keys (.env), the database (data/), logs and backups — in
 * the place each system expects:
 *
 *  - Mac:     ~/Library/Application Support/Budget Calendar
 *  - Windows: %APPDATA%\Budget Calendar (…\AppData\Roaming\Budget Calendar)
 *  - Linux:   $XDG_DATA_HOME/budget-calendar (~/.local/share/budget-calendar)
 *
 * BUDGET_HOME names another folder. A source checkout with its own .env (the
 * developer's) uses that instead, so `npm start` there runs on the same data
 * as `bash init.sh`.
 */

export interface PlatformInfo {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
}

const here = (): PlatformInfo => ({ platform: process.platform, home: homedir(), env: process.env });

/** The per-user folder for this system. */
export function appFolder({ platform, home, env }: PlatformInfo = here()): string {
  if (platform === 'win32') return path.win32.join(env.APPDATA || path.win32.join(home, 'AppData', 'Roaming'), 'Budget Calendar');
  if (platform === 'darwin') return path.posix.join(home, 'Library', 'Application Support', 'Budget Calendar');
  return path.posix.join(env.XDG_DATA_HOME || path.posix.join(home, '.local', 'share'), 'budget-calendar');
}

/** What lives in the folder. The database folder follows BUDGET_DATA_DIR in its .env, if set. */
export const appPaths = (folder: string) => ({
  envPath: path.join(folder, '.env'),
  dataDir: path.join(folder, 'data'),
  logsDir: path.join(folder, 'logs'),
  backupsDir: path.join(folder, 'backups'),
});

/** Is `dir` a Budget Calendar source checkout someone has set up (its own .env)? */
function isSetUpCheckout(dir: string): boolean {
  if (!existsSync(path.join(dir, '.env'))) return false;
  try {
    return (JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { name?: string }).name === 'budget-calendar';
  } catch {
    return false;
  }
}

/** The folder this run uses, and why: BUDGET_HOME, a developer's checkout, or the per-user folder. */
export function resolveAppHome(cwd: string = process.cwd(), info: PlatformInfo = here()): { folder: string; source: 'BUDGET_HOME' | 'checkout' | 'user' } {
  if (info.env.BUDGET_HOME) return { folder: path.resolve(info.env.BUDGET_HOME), source: 'BUDGET_HOME' };
  if (isSetUpCheckout(cwd)) return { folder: cwd, source: 'checkout' };
  return { folder: appFolder(info), source: 'user' };
}

const NEW_ENV = `# Budget Calendar's settings and keys — written by the app (Settings). Keep this file private.
`;

/** Makes the folder and an empty, owner-only .env when they don't exist yet. Returns the .env's path. */
export function prepareAppFolder(folder: string): string {
  const { envPath } = appPaths(folder);
  mkdirSync(folder, { recursive: true });
  if (!existsSync(envPath)) {
    writeFileSync(envPath, NEW_ENV, { mode: 0o600 });
    // On Windows this does nothing; the per-user folder is the protection there (only that user can open it).
    chmodSync(envPath, 0o600);
  }
  return envPath;
}
