import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { format } from 'node:util';

/**
 * The server's log, for when something goes wrong and there's no terminal
 * to read (the desktop app): one file, `budget-calendar.log`, in the app
 * folder's logs/, rotated at `maxBytes` with `keep` older files beside it
 * (`.1` is the newest). Writing never throws — a log that can't be written
 * must not take the app down — and every write is its own append, so no
 * file stays open (Windows can rename it).
 *
 * Nothing secret is written on purpose (the code logs its own words), and
 * whatever leaves the log for a person — the diagnostics' recent errors — is
 * scrubbed too.
 */
export const LOG_FILE = 'budget-calendar.log';
const DEFAULT_MAX_BYTES = 1024 * 1024;
const DEFAULT_KEEP = 3;
/** Read back from the newest files only: enough for "recent". */
const TAIL_BYTES = 128 * 1024;

type Level = 'info' | 'warn' | 'error';

export interface FileLog {
  /** Where the current file is. */
  file: string;
  write: (level: Level, text: string) => void;
  /** The latest warnings and errors (their first line), oldest first, scrubbed. */
  recentProblems: (limit?: number) => { at: string; text: string }[];
}

export function createFileLog({
  dir,
  maxBytes = DEFAULT_MAX_BYTES,
  keep = DEFAULT_KEEP,
  now = () => new Date(),
  rename = renameSync,
}: {
  dir: string;
  maxBytes?: number;
  keep?: number;
  now?: () => Date;
  /** Injectable for tests (Windows refuses to rename a file another program holds open). */
  rename?: (from: string, to: string) => void;
}): FileLog {
  const file = path.join(dir, LOG_FILE);
  const older = (n: number) => `${file}.${n}`;

  /**
   * Only once the current file can move does anything shift: if it can't
   * (held open), nothing older is dropped and writing carries on in it.
   */
  const rotate = () => {
    const parked = `${file}.rotating`;
    rename(file, parked);
    try {
      rmSync(older(keep), { force: true });
      for (let n = keep - 1; n >= 1; n -= 1) if (existsSync(older(n))) rename(older(n), older(n + 1));
    } finally {
      rename(parked, older(1));
    }
  };

  return {
    file,
    write(level, text) {
      // Continuation lines are indented, so each entry starts with its time.
      const line = `${now().toISOString()} ${level.toUpperCase()} ${text.replace(/\r?\n/g, '\n    ')}\n`;
      try {
        mkdirSync(dir, { recursive: true });
        if (existsSync(file) && statSync(file).size + Buffer.byteLength(line) > maxBytes) {
          try {
            rotate();
          } catch {
            // Couldn't move it now (held open): keep writing to it, and try again on the next line.
          }
        }
        appendFileSync(file, line);
      } catch {
        // A full disk or a folder that can't be written: the app carries on without its log.
      }
    },
    recentProblems(limit = 10) {
      const entries: { at: string; text: string }[] = [];
      for (const name of [older(1), file]) {
        let text: string;
        try {
          const size = statSync(name).size;
          text = readFileSync(name).subarray(Math.max(0, size - TAIL_BYTES)).toString('utf8');
        } catch {
          continue;
        }
        for (const line of text.split('\n')) {
          const match = /^(\S+Z) (WARN|ERROR) (.*)$/.exec(line);
          if (match) entries.push({ at: match[1]!, text: scrub(match[3]!) });
        }
      }
      return entries.slice(-limit);
    },
  };
}

/**
 * Writes what the server prints — info, warnings and errors — into the log
 * as well (it still prints). The server prints nothing else. Returns how to
 * stop.
 */
export function captureConsole(log: FileLog): () => void {
  const original = { info: console.info, warn: console.warn, error: console.error };
  const tee =
    (level: Level, print: (...args: unknown[]) => void) =>
    (...args: unknown[]) => {
      print(...args);
      log.write(level, format(...args));
    };
  console.info = tee('info', original.info);
  console.warn = tee('warn', original.warn);
  console.error = tee('error', original.error);
  return () => Object.assign(console, original);
}

/**
 * What may leave the log for a person to share: no keys or tokens, no
 * credentials in addresses, no email addresses, no amounts, no account or
 * card numbers, nothing quoted (names and bank text come quoted in errors),
 * no home folder (it carries the user's name). Short numbers (an HTTP status,
 * a year) stay.
 */
export function scrub(text: string): string {
  return text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@]*@/gi, (match) => `${match.slice(0, match.indexOf('//') + 2)}…@`)
    .replace(/[^\s@"'“”/…]+@[^\s@"'“”]+\.[a-z]{2,}/gi, '[email]')
    // A home folder's name is the person's (it may hold a space: "Jane Doe").
    .replace(/(\/Users|\/home)\/[^/]+/g, '$1/…')
    .replace(/([A-Za-z]:\\Users)\\[^\\]+/g, '$1\\…')
    .replace(/"[^"]*"|“[^”]*”|'[^'\s][^']*'/g, '"…"')
    .replace(/=\([^)]*\)/g, '=(…)')
    .replace(/\b(sk|pk|rk)-[A-Za-z0-9_-]{6,}/g, '[hidden]')
    // AWS access key ids; a Gmail app password ("abcd efgh ijkl mnop").
    .replace(/\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, '[hidden]')
    .replace(/\b[a-z]{4} [a-z]{4} [a-z]{4} [a-z]{4}\b/g, '[hidden]')
    .replace(/[A-Za-z0-9+/_=-]{24,}/g, '[hidden]')
    .replace(/[-−]?\$\s?\d[\d,]*(\.\d+)?/g, '[amount]')
    .replace(/\b\d[\d,]*\.\d{2}\b/g, '[amount]')
    .replace(/\d{5,}/g, '[number]')
    .replace(/\(\d{4}\)/g, '(…)')
    .slice(0, 240);
}
