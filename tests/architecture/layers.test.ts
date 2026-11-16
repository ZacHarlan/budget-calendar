import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { describe, expect, test } from 'vitest';

/**
 * Executable architecture tests.
 *
 * Layer rule (see AGENTS.md): components → hooks → services → db, never
 * reversed and never skipped downward past services into db. These tests
 * scan real import statements, so violations fail CI instead of living in
 * prose nobody re-reads.
 */

const SRC_ROOT = resolve(__dirname, '../../src');

interface SourceFile {
  /** Project-relative path, e.g. "src/hooks/useAccounts.ts". */
  path: string;
  /** Import specifiers: bare package names and normalized internal "src/..." paths. */
  imports: string[];
}

function walk(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) files.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.(ts|tsx)$/.test(name)) files.push(full);
  }
  return files;
}

function parseImports(filePath: string): string[] {
  const source = readFileSync(filePath, 'utf8');
  const specifiers: string[] = [];
  const importRe = /(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g;
  for (const match of source.matchAll(importRe)) {
    const spec = match[1] ?? match[2];
    if (spec) specifiers.push(spec);
  }
  return specifiers.map((spec) => {
    if (!spec.startsWith('.')) return spec; // bare package
    const abs = resolve(join(filePath, '..'), spec);
    return `src/${relative(SRC_ROOT, abs).split(sep).join('/')}`;
  });
}

const sourceFiles: SourceFile[] = walk(SRC_ROOT).map((file) => ({
  path: `src/${relative(SRC_ROOT, file).split(sep).join('/')}`,
  imports: parseImports(file),
}));

const inLayer = (layer: string) => sourceFiles.filter((f) => f.path.startsWith(`src/${layer}/`));

function violations(
  files: SourceFile[],
  isForbidden: (spec: string) => boolean,
): { file: string; spec: string }[] {
  const found: { file: string; spec: string }[] = [];
  for (const file of files) {
    for (const spec of file.imports) {
      if (isForbidden(spec)) found.push({ file: file.path, spec });
    }
  }
  return found;
}

function explain(found: { file: string; spec: string }[], why: string, fix: string): string {
  return [
    ...found.map((v) => `❌ ${v.file} imports "${v.spec}"`),
    `   WHY: ${why}`,
    `   FIX: ${fix}`,
  ].join('\n');
}

/**
 * Pure display formatters components are allowed to use. These modules
 * contain no business logic and import nothing below the services layer.
 * Trim rather than grow this list.
 */
const COMPONENT_FORMATTER_ALLOWLIST = ['src/services/money', 'src/services/dateUtils'];

describe('layer: components (presentation only)', () => {
  const components = inLayer('components');

  test('components exist to test', () => {
    expect(components.length).toBeGreaterThan(0);
  });

  test('components never import the db layer or Dexie', () => {
    const found = violations(
      components,
      (spec) => spec.startsWith('src/db') || spec === 'dexie' || spec.startsWith('dexie/'),
    );
    expect(
      found,
      explain(
        found,
        'components must stay presentation-only and never reach into persistence.',
        'read data through a hook (src/hooks/), which calls the service facade (src/services/dataService.ts).',
      ),
    ).toHaveLength(0);
  });

  test('components never import services (except the pure display formatters)', () => {
    const found = violations(
      components,
      (spec) => spec.startsWith('src/services') && !COMPONENT_FORMATTER_ALLOWLIST.includes(spec),
    );
    expect(
      found,
      explain(
        found,
        'business logic belongs behind hooks; components may only use the allowlisted pure formatters (money, dateUtils).',
        'move the call into a hook in src/hooks/ and consume the hook, or (for a new pure formatter) extend COMPONENT_FORMATTER_ALLOWLIST with justification.',
      ),
    ).toHaveLength(0);
  });
});

describe('one way to show an amount', () => {
  /** The one component module that turns cents into text; everything else asks it via useMoney(). */
  const FORMATTER_HOME = 'src/components/ui/useMoney.ts';

  test('components format money only through useMoney()', () => {
    const found = inLayer('components')
      .filter((f) => f.path !== FORMATTER_HOME)
      .filter((f) => /\bformatCents(Abs)?\b/.test(readFileSync(resolve(SRC_ROOT, '..', f.path), 'utf8')))
      .map((f) => ({ file: f.path, spec: 'formatCents / formatCentsAbs' }));
    expect(
      found,
      explain(
        found,
        'amounts are shown one way everywhere, through useMoney().',
        'use `const money = useMoney()` from src/components/ui/useMoney.ts (money.cents / .abs / .signed / .percent / .compact).',
      ),
    ).toHaveLength(0);
  });
});

describe('layer: hooks (state & orchestration)', () => {
  const hooks = inLayer('hooks');

  test('hooks never skip past services into the db layer', () => {
    const found = violations(
      hooks,
      (spec) => spec.startsWith('src/db') || spec === 'dexie' || spec.startsWith('dexie/'),
    );
    expect(
      found,
      explain(
        found,
        'the dependency chain is components → hooks → services → db; skipping into db bypasses the service layer.',
        'call the operation via src/services/dataService.ts (add a facade export there if one is missing).',
      ),
    ).toHaveLength(0);
  });

  test('hooks never import components (no upward dependencies)', () => {
    const found = violations(hooks, (spec) => spec.startsWith('src/components'));
    expect(
      found,
      explain(
        found,
        'hooks feeding presentation must not depend on presentation — that inverts the layer direction.',
        'move shared shapes to src/types/ and import them from there.',
      ),
    ).toHaveLength(0);
  });
});

describe('layer: services (pure business logic)', () => {
  const services = inLayer('services');

  test('services never import React or components/hooks', () => {
    const found = violations(
      services,
      (spec) =>
        spec === 'react' ||
        spec === 'react-dom' ||
        spec.startsWith('react/') ||
        spec.startsWith('react-dom/') ||
        spec.startsWith('src/components') ||
        spec.startsWith('src/hooks'),
    );
    expect(
      found,
      explain(
        found,
        'services must stay framework-free and unit-testable without a DOM.',
        'keep React state in src/hooks/; pass plain data into the service function instead.',
      ),
    ).toHaveLength(0);
  });
});

describe('layer: db (repository layer)', () => {
  const dbFiles = inLayer('db');

  test('db never imports services, hooks, or components', () => {
    const found = violations(
      dbFiles,
      (spec) =>
        spec.startsWith('src/services') || spec.startsWith('src/hooks') || spec.startsWith('src/components'),
    );
    expect(
      found,
      explain(
        found,
        'the repository layer is the bottom of the stack; importing upward creates cycles.',
        'move the shared logic into src/services/ (called by both) or the shared type into src/types/.',
      ),
    ).toHaveLength(0);
  });
});

describe('third-party boundaries', () => {
  test('Dexie is only touched by the legacy IndexedDB reader', () => {
    const found = violations(
      sourceFiles.filter((f) => f.path !== 'src/db/legacyIndexedDb.ts'),
      (spec) => spec === 'dexie' || spec.startsWith('dexie'),
    );
    expect(
      found,
      explain(
        found,
        'all data lives in Postgres behind the API; Dexie survives only to read pre-Postgres browser data once (src/db/legacyIndexedDb.ts).',
        'persist through a RepoApi method (src/types → server/repos.ts → src/db/*Repo.ts) instead of browser storage.',
      ),
    ).toHaveLength(0);
  });

  test('cross-layer types come only from src/types (no parallel types modules)', () => {
    const found = violations(
      sourceFiles,
      (spec) => spec.startsWith('src/') && /\/types(\/|$)/.test(spec) && !spec.startsWith('src/types'),
    );
    expect(
      found,
      explain(
        found,
        'src/types/index.ts is the canonical shared-types module; parallel types files fragment the contract.',
        'move the shared type into src/types/index.ts and import it from there.',
      ),
    ).toHaveLength(0);
  });

  /** The repository layer's HTTP client: the single place src/ touches the network. */
  const HTTP_CLIENT = 'src/db/http.ts';

  test('no fetch()/XHR outside src/db/http.ts', () => {
    const offenders: string[] = [];
    for (const file of walk(SRC_ROOT)) {
      const path = `src/${relative(SRC_ROOT, file).split(sep).join('/')}`;
      if (path === HTTP_CLIENT) continue;
      const source = readFileSync(file, 'utf8');
      if (/\bfetch\s*\(|XMLHttpRequest/.test(source)) offenders.push(path);
    }
    expect(
      offenders,
      [
        ...offenders.map((f) => `❌ ${f} performs a network call`),
        '   WHY: persistence is the local API server; one audited client (src/db/http.ts) keeps every request same-origin.',
        '   FIX: add a RepoApi method (src/types) + repository function in src/db/ that calls rpc()/apiRequest().',
      ].join('\n'),
    ).toHaveLength(0);
  });

  test('the HTTP client only talks to same-origin /api, never a secret or third party', () => {
    const source = readFileSync(join(SRC_ROOT, 'db/http.ts'), 'utf8');
    const code = source.replace(/^\s*(\/\/|\*|\/\*).*$/gm, '');
    const problems = [
      /https?:\/\//.test(code) && 'contains an absolute URL',
      /import\.meta\.env|process\.env|Authorization/.test(code) && 'touches env vars or credentials',
      (code.match(/\bfetch\s*\(/g) ?? []).length !== 1 && 'must contain exactly one fetch call',
      !/fetch\(`\/api\/\$\{path\}`/.test(code) && 'must build its URL as `/api/${path}`',
    ].filter(Boolean);
    expect(
      problems,
      [
        ...problems.map((p) => `❌ src/db/http.ts ${p}`),
        '   WHY: database and SimpleFIN credentials live in .env on the server side; browser code must only call /api.',
        '   FIX: put protocol/credential logic in server/ instead.',
      ].join('\n'),
    ).toHaveLength(0);
  });

  test('src/ never imports the server, and the server only reuses pure src modules', () => {
    const upward = violations(sourceFiles, (spec) => /(^|\/)server(\/|$)/.test(spec) && !spec.startsWith('src/'));
    expect(upward, explain(upward, 'the browser bundle must never contain server code (pg, credentials).', 'share shapes via src/types instead.')).toHaveLength(0);

    // The server may reuse any src/types or src/services module whose WHOLE
    // import closure is pure: no src/db (the browser's HTTP client), hooks,
    // components, React or Dexie. Checked transitively, so a shared module
    // cannot quietly start pulling browser code into the server — and no
    // hand-kept allowlist has to grow each time a pure helper is shared.
    const SERVER_ROOT = resolve(SRC_ROOT, '../server');
    const byPath = new Map(sourceFiles.map((f) => [f.path.replace(/\.(ts|tsx)$/, ''), f]));
    const impure = (spec: string) =>
      /^src\/(db|hooks|components)(\/|$)/.test(spec) || ['react', 'react-dom', 'dexie'].some((pkg) => spec === pkg || spec.startsWith(`${pkg}/`));
    const impurityOf = (spec: string, seen = new Set<string>()): string | null => {
      if (impure(spec)) return spec;
      if (!spec.startsWith('src/') || seen.has(spec)) return null;
      seen.add(spec);
      const file = byPath.get(spec) ?? byPath.get(`${spec}/index`);
      for (const next of file?.imports ?? []) {
        const bad = impurityOf(next, seen);
        if (bad) return `${spec} → ${bad}`;
      }
      return null;
    };
    const found: { file: string; spec: string }[] = [];
    for (const file of walk(SERVER_ROOT)) {
      for (const spec of parseImports(file)) {
        // parseImports normalizes relative specifiers against src/: "src/../src/x" → "src/x".
        const normalized = spec.replace(/^src\/\.\.\/src\//, 'src/');
        if (!normalized.startsWith('src/') || normalized.startsWith('src/../')) continue;
        const shareable = /^src\/(types|services)(\/|$)/.test(normalized);
        const bad = shareable ? impurityOf(normalized) : normalized;
        if (bad) found.push({ file: `server/${relative(SERVER_ROOT, file)}`, spec: bad });
      }
    }
    expect(
      found,
      explain(
        found,
        'the server may reuse only src/types and src/services modules that are pure all the way down — anything reaching src/db, hooks, components, React or Dexie would drag browser code into the server.',
        'keep the shared logic free of I/O (take data as arguments), or keep it in server/.',
      ),
    ).toHaveLength(0);
  });

  test('SimpleFIN secrets can never be bundled: no VITE_-prefixed keys, .env is gitignored', () => {
    const root = resolve(SRC_ROOT, '..');
    expect(readFileSync(join(root, '.env.example'), 'utf8')).not.toMatch(/^\s*VITE_/m);
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toMatch(/^\.env$/m);
  });
});

describe('layer: the desktop app (desktop/)', () => {
  const ROOT = resolve(SRC_ROOT, '..');
  /** Every import of every non-test file in a folder, as written. */
  const importsIn = (folder: string) =>
    walk(join(ROOT, folder)).flatMap((file) => {
      const source = readFileSync(file, 'utf8');
      const specs = [...source.matchAll(/(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g)].map((match) => match[1] ?? match[2]!);
      return specs.map((spec) => ({ file: relative(ROOT, file).split(sep).join('/'), spec, target: spec.startsWith('.') ? relative(ROOT, resolve(join(file, '..'), spec)).split(sep).join('/') : spec }));
    });

  test('desktop/ may use the server; the server and the browser app never use desktop/ — and only desktop/main.ts touches Electron', () => {
    const reversed = [...importsIn('server'), ...importsIn('src')].filter(({ target }) => target === 'desktop' || target.startsWith('desktop/'));
    expect(reversed, reversed.map(({ file, spec }) => `❌ ${file} imports ${spec}: the desktop app is the outermost layer.`).join('\n')).toEqual([]);

    const electron = [...importsIn('desktop'), ...importsIn('server'), ...importsIn('src')].filter(({ file, spec }) => (spec === 'electron' || spec.startsWith('electron/')) && file !== 'desktop/main.ts');
    expect(electron, electron.map(({ file }) => `❌ ${file} imports Electron: keep decisions in desktop/shell.ts (testable without it).`).join('\n')).toEqual([]);

    const browser = importsIn('desktop').filter(({ target }) => /^src\/(db|hooks|components)(\/|$)/.test(target) || ['react', 'react-dom', 'dexie'].includes(target));
    expect(browser, browser.map(({ file, spec }) => `❌ ${file} imports ${spec}: the desktop app runs the server, not the browser app's code.`).join('\n')).toEqual([]);
  });
});
