import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { promisify } from 'node:util';

/**
 * The folder receipts arrive in — iCloud Drive/Receipts by default, filled
 * from the phone — read as plain files. Nothing here calls the model: this is
 * listing, reading, and turning any picture (an iPhone's HEIC, a scanned PDF)
 * into a JPEG small enough to send.
 */

export const DEFAULT_RECEIPTS_DIR = join(homedir(), 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'Receipts');

const PICTURES = new Set(['.jpg', '.jpeg', '.png', '.heic', '.heif', '.pdf', '.webp', '.tif', '.tiff']);
/** Bigger than any photo of a receipt: something else was put in the folder. */
const MAX_BYTES = 25 * 1024 * 1024;
/** The long edge the model is shown: plenty to read a receipt, and a modest number of tokens. */
const MAX_EDGE = 2000;

export interface FolderFile {
  name: string;
  path: string;
  size: number;
  mtimeMs: number;
}

export type FolderListing = { readable: true; files: FolderFile[]; downloading: string[] } | { readable: false; problem: string };

export type RunCommand = (command: string, args: string[]) => Promise<unknown>;
const execFileAsync = promisify(execFile);
const runCommand: RunCommand = (command, args) => execFileAsync(command, args, { timeout: 60_000 });

export interface ReceiptFolder {
  /** How to say where it is ("iCloud Drive › Receipts"). */
  label: string;
  /** Where it is; absent when this computer can't read receipts from a folder. */
  path?: string;
  list(): Promise<FolderListing>;
  /** The picture as a JPEG, at most MAX_EDGE pixels on its long side (the first page of a PDF). */
  toJpeg(file: FolderFile): Promise<Buffer>;
  readBytes(file: FolderFile): Promise<Buffer>;
  /** Asks iCloud to download a file it only keeps a placeholder for; it is picked up once it arrives. */
  download(path: string): Promise<void>;
}

/** Where macOS keeps its image tool (HEIC, PDF → JPEG); without it, pictures can't be converted here. */
const SIPS = '/usr/bin/sips';

/**
 * The receipts folder when this computer can convert pictures (a Mac); on
 * Windows and elsewhere, a folder that says so and never runs a tool.
 * (Adding receipts on the Receipts page works everywhere.)
 */
export function receiptFolderFor(dir: string, { platform = process.platform, hasTool = existsSync }: { platform?: NodeJS.Platform; hasTool?: (path: string) => boolean } = {}): ReceiptFolder {
  if (platform === 'darwin' && hasTool(SIPS)) return createReceiptFolder(dir);
  const problem = 'Reading receipts from a folder needs a Mac (it uses macOS’s own picture tools).';
  return {
    label: 'a receipts folder',
    list: async () => ({ readable: false, problem }),
    toJpeg: () => Promise.reject(new Error(problem)),
    readBytes: () => Promise.reject(new Error(problem)),
    download: async () => undefined,
  };
}

export function createReceiptFolder(dir: string, run: RunCommand = runCommand, name?: string): ReceiptFolder {
  const label = name ?? (dir === DEFAULT_RECEIPTS_DIR ? 'iCloud Drive › Receipts' : dir.replace(homedir(), '~'));

  return {
    label,
    path: dir,

    async list(): Promise<FolderListing> {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        const blocked = (errorCode: string | undefined) => errorCode === 'EPERM' || errorCode === 'EACCES';
        const notAllowed =
          "macOS isn't letting the app read iCloud Drive. Open System Settings › Privacy & Security › Full Disk Access, turn on Visual Studio Code (or the app you start Budget Calendar from), then quit and reopen it.";
        if (code === 'ENOENT') {
          // macOS privacy protection makes everything in iCloud Drive look missing: check the folder above it.
          const parentBlocked = await readdir(dirname(dir)).then(
            () => false,
            (parentError: NodeJS.ErrnoException) => blocked(parentError.code),
          );
          if (parentBlocked) return { readable: false, problem: notAllowed };
          // Readable but not there yet: make it, so it appears on the phone ready to save into.
          const made = await mkdir(dir).then(
            () => true,
            () => false,
          );
          if (made) return { readable: true, files: [], downloading: [] };
          return { readable: false, problem: `There is no ${label} folder yet. Make one named "Receipts" in iCloud Drive (the Files app on the iPhone, or Finder), then save receipts into it.` };
        }
        if (blocked(code)) return { readable: false, problem: notAllowed };
        return { readable: false, problem: `The ${label} folder could not be read.` };
      }

      const files: FolderFile[] = [];
      const downloading: string[] = [];
      for (const entry of entries) {
        // iCloud keeps a file it has not downloaded as ".Name.jpg.icloud".
        const placeholder = /^\.(.+)\.icloud$/.exec(entry.name);
        if (placeholder && PICTURES.has(extname(placeholder[1]!).toLowerCase())) {
          downloading.push(join(dir, placeholder[1]!));
          continue;
        }
        if (!entry.isFile() || entry.name.startsWith('.') || !PICTURES.has(extname(entry.name).toLowerCase())) continue;
        const path = join(dir, entry.name);
        const info = await stat(path).catch(() => null);
        if (!info || info.size === 0 || info.size > MAX_BYTES) continue;
        files.push({ name: entry.name, path, size: info.size, mtimeMs: Math.round(info.mtimeMs) });
      }
      return { readable: true, files: files.sort((a, b) => a.mtimeMs - b.mtimeMs), downloading };
    },

    readBytes: (file) => readFile(file.path),

    async toJpeg(file: FolderFile): Promise<Buffer> {
      const work = await mkdtemp(join(tmpdir(), 'receipt-'));
      try {
        const out = join(work, 'receipt.jpg');
        // macOS's own image tool: HEIC, PNG, TIFF and PDF in; a JPEG no bigger than needed out.
        await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '85', '-Z', String(MAX_EDGE), file.path, '--out', out]);
        return await readFile(out);
      } finally {
        await rm(work, { recursive: true, force: true });
      }
    },

    async download(path: string): Promise<void> {
      await run('brctl', ['download', path]).catch(() => undefined);
    },
  };
}
