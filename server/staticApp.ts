import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import type { Hono } from 'hono';

/**
 * Serves the built web app (Vite's `dist/`) from the API server, so the
 * installed app is one program at one address. Registered after every /api
 * route: an /api path nobody answered is a JSON 404, never the page.
 *
 *  - A file in the folder is served as itself — hashed `assets/` for a year,
 *    anything else revalidated.
 *  - Any other path without a file extension is an app route (a reload on
 *    /reports, say): it gets index.html.
 *  - The page carries a Content-Security-Policy: scripts, styles, pictures and
 *    requests only from this server (images may also be data:/blob:, for
 *    receipt previews), never framed, no plugins.
 *  - Nothing outside the folder is reachable (`..` and encoded tricks fail).
 */

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

export const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  // React sets style attributes; Tailwind is a stylesheet.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const PAGE_HEADERS = {
  'Content-Security-Policy': PAGE_CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-cache',
};

/** The file under `root` that `path` names, or null when it would leave the folder. */
function inside(root: string, path: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const file = normalize(join(root, decoded));
  return file === root || file.startsWith(root.endsWith(sep) ? root : root + sep) ? file : null;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

export function serveApp(app: Hono, staticDir: string): void {
  const root = normalize(staticDir);
  const page = () => readFile(join(root, 'index.html'));

  app.on(['GET', 'HEAD'], '*', async (c) => {
    const path = c.req.path;
    if (path === '/api' || path.startsWith('/api/')) return c.json({ code: 'not-found', message: 'Not found.' }, 404);

    const file = path === '/' ? null : inside(root, path);
    if (file && (await isFile(file))) {
      const type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
      const headers: Record<string, string> = {
        'Content-Type': type,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      };
      if (type.startsWith('text/html')) Object.assign(headers, PAGE_HEADERS);
      return c.body(c.req.method === 'HEAD' ? null : new Uint8Array(await readFile(file)), 200, headers);
    }
    // A missing file (a stale asset, a typo) is a 404, not the page.
    if (path !== '/' && extname(path) !== '') return c.text('Not found.', 404);
    return c.body(c.req.method === 'HEAD' ? null : new Uint8Array(await page()), 200, { 'Content-Type': TYPES['.html']!, ...PAGE_HEADERS });
  });
}
