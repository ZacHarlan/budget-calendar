/**
 * Bundles the desktop app (desktop/main.ts, with the server it starts) into
 * dist-desktop/main.mjs, with the SQL migrations and the menu-bar/tray
 * icons beside it. Packages from node_modules (Electron, PGlite, …) stay
 * outside the bundle; electron-builder ships the app's dependencies with it.
 * Needs the web app built first (dist/, `npm run build`).
 *
 *   node scripts/build-desktop.mjs     (part of `npm run desktop` and `npm run desktop:dist`)
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

const OUT = 'dist-desktop';
if (!existsSync('dist/index.html')) throw new Error('Build the web app first: npm run build');
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
rmSync(OUT, { recursive: true, force: true });
await build({
  entryPoints: ['desktop/main.ts'],
  outfile: `${OUT}/main.mjs`,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  packages: 'external',
  sourcemap: true,
  logLevel: 'warning',
  define: { __APP_VERSION__: JSON.stringify(version) },
});
mkdirSync(`${OUT}/migrations`, { recursive: true });
const migrations = readdirSync('server/migrations').filter((name) => name.endsWith('.sql'));
for (const name of migrations) cpSync(`server/migrations/${name}`, `${OUT}/migrations/${name}`);
mkdirSync(`${OUT}/icons`, { recursive: true });
for (const name of readdirSync('desktop/icons').filter((file) => file.endsWith('.png'))) cpSync(`desktop/icons/${name}`, `${OUT}/icons/${name}`);
console.log(`desktop bundle: ${OUT}/main.mjs (+ ${migrations.length} migrations, icons)`);
