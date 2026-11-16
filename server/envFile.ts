import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

/** Blocks for `ms` (a few tries a second at most, only when a rename is refused). */
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** Errors Windows gives while antivirus or the search indexer briefly holds a file open. */
const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RENAME_TRIES = 8;

/**
 * The gitignored root `.env`: read on every use (so a pasted token works
 * without a restart) and rewritten when the server obtains a credential of
 * its own — SimpleFIN's access URL, Gmail's refresh token. Our own parser,
 * because Vite's load-once env handling fits neither.
 */

export function parseEnv(content: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of content.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    let value = match[2] ?? '';
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    values[match[1]!] = value;
  }
  return values;
}

/** Replaces `key`'s line in place (keeping comments/ordering) or appends it. */
export function upsertEnvValue(content: string, key: string, value: string): string {
  const lineRe = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=.*$`, 'm');
  // Function replacer: "$" sequences in credentials must not be interpreted.
  if (lineRe.test(content)) return content.replace(lineRe, () => `${key}=${value}`);
  const separator = content === '' || content.endsWith('\n') ? '' : '\n';
  return `${content}${separator}${key}=${value}\n`;
}

export function readEnvFile(envPath: string): string {
  return existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
}

/**
 * Atomic (write + rename) and owner-only, since it holds credentials. (On
 * Windows the mode does nothing; the per-user folder is the protection.)
 * Windows antivirus can hold a just-written file for a moment, refusing the
 * rename: it is tried again, briefly, before giving up.
 */
export function writeEnvFile(envPath: string, content: string, rename: (from: string, to: string) => void = renameSync): void {
  const tmpPath = `${envPath}.tmp`;
  writeFileSync(tmpPath, content, { mode: 0o600 });
  // `mode` only applies when the file is created; a temp file left by a crash keeps its old one.
  chmodSync(tmpPath, 0o600);
  for (let attempt = 1; ; attempt += 1) {
    try {
      rename(tmpPath, envPath);
      return;
    } catch (error) {
      if (!BUSY.has((error as NodeJS.ErrnoException).code ?? '') || attempt >= RENAME_TRIES) throw error;
      pause(25 * attempt);
    }
  }
}

/** Sets several keys in one atomic write. */
export function updateEnvFile(envPath: string, values: Record<string, string>, rename?: (from: string, to: string) => void): void {
  let content = readEnvFile(envPath);
  for (const [key, value] of Object.entries(values)) content = upsertEnvValue(content, key, value);
  writeEnvFile(envPath, content, rename);
}
