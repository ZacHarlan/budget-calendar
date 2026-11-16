import { closeSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';

/**
 * One process per data folder. The built-in database (PGlite) keeps its files
 * in the folder and has no protection of its own: two processes writing it at
 * once would corrupt it. A lock file names the process holding the folder; a
 * second one is refused with a plain message. A lock left behind by a process
 * that no longer exists (a crash, a power cut) is taken over.
 */

export const LOCK_FILE = 'budget-calendar.lock';

/** Thrown when another running copy holds the folder; the message is for people, not logs. */
export class DataFolderInUse extends Error {}

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, it's just not ours to signal.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * Takes the folder for this process; returns the release. `pid` and `running`
 * are injectable for tests.
 */
export function lockDataFolder(dir: string, { pid = process.pid, running = isRunning }: { pid?: number; running?: (pid: number) => boolean } = {}): () => void {
  const path = join(dir, LOCK_FILE);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(path, 'wx');
      writeSync(fd, JSON.stringify({ pid, since: new Date().toISOString() }));
      closeSync(fd);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        try {
          if (holder(path) === pid) unlinkSync(path);
        } catch {
          // Already gone: nothing to release.
        }
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const other = holder(path);
      // Held by a running process — this one included: two databases on one folder corrupt it just the same.
      if (other !== null && (other === pid || running(other))) {
        throw new DataFolderInUse(`Budget Calendar is already running with this data (process ${other}). Close the other copy, then start it again.`);
      }
      // Left behind by a process that's gone (or unreadable): take it over.
      unlinkSync(path);
    }
  }
  throw new DataFolderInUse('Budget Calendar could not lock its data folder. Close any other copy, then start it again.');
}

function holder(path: string): number | null {
  try {
    const { pid } = JSON.parse(readFileSync(path, 'utf8')) as { pid?: unknown };
    return typeof pid === 'number' ? pid : null;
  } catch {
    return null;
  }
}
