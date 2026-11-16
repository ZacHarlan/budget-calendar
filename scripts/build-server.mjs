/**
 * Bundles the server (server/start.ts, with every server/ and src/services
 * module it imports) into dist-server/start.mjs, and copies the SQL
 * migrations beside it (server/db/migrate.ts looks there when bundled).
 * Packages from node_modules stay outside the bundle — PGlite loads its
 * WebAssembly files from its own folder — so the app ships with them.
 *
 *   node scripts/build-server.mjs     (part of `npm run build`)
 */
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

const OUT = 'dist-server';
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
rmSync(OUT, { recursive: true, force: true });
await build({
  entryPoints: ['server/start.ts'],
  outfile: `${OUT}/start.mjs`,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  packages: 'external',
  sourcemap: true,
  logLevel: 'warning',
  // The version the app reports (Settings › About, diagnostics): fixed at build time.
  define: { __APP_VERSION__: JSON.stringify(version) },
});
mkdirSync(`${OUT}/migrations`, { recursive: true });
const migrations = readdirSync('server/migrations').filter((name) => name.endsWith('.sql'));
for (const name of migrations) cpSync(`server/migrations/${name}`, `${OUT}/migrations/${name}`);
console.log(`server bundle: ${OUT}/start.mjs (+ ${migrations.length} migrations)`);
