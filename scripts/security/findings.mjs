/**
 * Shared helpers for the security scans: reduce raw scanner output so
 * published results never carry secret values, find committed lockfiles,
 * and check that every OSV ignore is dated and reasoned.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';

export const RESULTS_DIR = 'security-results';

export const LOCKFILE_NAMES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'Cargo.lock',
  'go.sum',
  'poetry.lock',
  'Pipfile.lock',
  'composer.lock',
  'Gemfile.lock',
  'packages.lock.json',
]);

export function repoRoot() {
  return execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
}

export function toolsDir() {
  return process.env.SECURITY_TOOLS_DIR || join(repoRoot(), '.security-tools');
}

export function resultsDir() {
  const dir = join(repoRoot(), RESULTS_DIR);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function platformKey() {
  const os = process.platform === 'win32' ? 'windows' : process.platform;
  const arch = process.arch === 'x64' ? 'x64' : process.arch === 'arm64' ? 'arm64' : process.arch;
  return `${os}-${arch}`;
}

export function readJson(path, fallback = null) {
  if (!existsSync(path)) return fallback;
  const text = readFileSync(path, 'utf8').trim();
  if (!text) return fallback;
  return JSON.parse(text);
}

export function writeJson(path, value) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function appendSummary(markdown) {
  const path = process.env.GITHUB_STEP_SUMMARY;
  if (path) appendFileSync(path, `${markdown}\n`);
}

export function markdownTable(headers, rows) {
  const escape = (value) => String(value ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const line = (cells) => `| ${cells.map(escape).join(' | ')} |`;
  return [line(headers), `| ${headers.map(() => '---').join(' | ')} |`, ...rows.map(line)].join('\n');
}

/** Keep only rule, file, line, and commit — never the secret, match, or surrounding line. */
export function reduceGitleaks(raw) {
  const items = Array.isArray(raw) ? raw : [];
  return items.map((item) => ({
    rule: String(item.RuleID ?? item.rule ?? ''),
    file: String(item.File ?? item.file ?? ''),
    line: Number(item.StartLine ?? item.line ?? 0),
    commit: String(item.Commit ?? item.commit ?? ''),
  }));
}

export function gitleaksSummary(findings) {
  if (findings.length === 0) return '## Gitleaks\n\nNo secrets found.\n';
  return [
    '## Gitleaks',
    '',
    `${findings.length} finding(s). Secret values are omitted.`,
    '',
    markdownTable(
      ['Rule', 'File', 'Line', 'Commit'],
      findings.map((f) => [f.rule, f.file, f.line, f.commit]),
    ),
    '',
  ].join('\n');
}

export function reduceOsv(raw) {
  const findings = [];
  for (const result of raw?.results ?? []) {
    const source = result?.source?.path ?? '';
    for (const pkg of result?.packages ?? []) {
      const name = pkg?.package?.name ?? '';
      const version = pkg?.package?.version ?? '';
      const groups = Array.isArray(pkg?.groups) && pkg.groups.length > 0
        ? pkg.groups
        : (pkg?.vulnerabilities ?? []).map((vuln) => ({
            ids: [vuln.id],
            aliases: vuln.aliases ?? [],
            max_severity: vuln?.database_specific?.severity ?? '',
          }));
      for (const group of groups) {
        findings.push({
          id: String(group.ids?.[0] ?? ''),
          aliases: (group.aliases ?? group.ids ?? []).map(String),
          package: String(name),
          version: String(version),
          severity: String(group.max_severity ?? ''),
          source: source ? relative(repoRootSafe(), source) || source : '',
        });
      }
    }
  }
  return findings;
}

function repoRootSafe() {
  try {
    return repoRoot();
  } catch {
    return process.cwd();
  }
}

export function osvSummary(findings, lockfiles) {
  const scanned = lockfiles.length ? lockfiles.join(', ') : '(none)';
  if (findings.length === 0) return `## OSV-Scanner\n\nNo vulnerabilities in ${scanned}.\n`;
  return [
    '## OSV-Scanner',
    '',
    `${findings.length} finding(s) in ${scanned}.`,
    '',
    markdownTable(
      ['ID', 'Package', 'Version', 'Severity', 'Lockfile'],
      findings.map((f) => [f.id, f.package, f.version, f.severity, f.source]),
    ),
    '',
  ].join('\n');
}

export function reduceSemgrep(raw) {
  return (raw?.results ?? []).map((item) => ({
    rule: String(item.check_id ?? ''),
    file: String(item.path ?? ''),
    line: Number(item.start?.line ?? 0),
    severity: String(item.extra?.severity ?? ''),
    message: String(item.extra?.message ?? '').replace(/\s+/g, ' ').trim(),
  }));
}

export function semgrepSummary(findings) {
  if (findings.length === 0) return '## Semgrep\n\nNo findings.\n';
  return [
    '## Semgrep',
    '',
    `${findings.length} finding(s).`,
    '',
    markdownTable(
      ['Rule', 'File', 'Line', 'Severity', 'Message'],
      findings.map((f) => [f.rule, f.file, f.line, f.severity, f.message]),
    ),
    '',
  ].join('\n');
}

export function committedLockfiles(root = repoRoot()) {
  const listed = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8' });
  return listed
    .split('\0')
    .filter(Boolean)
    .filter((path) => LOCKFILE_NAMES.has(basename(path)))
    .sort();
}

/**
 * Every [[IgnoredVulns]] entry must name an id, a reason, and an expiry date
 * (`effectiveUntil` or the older `ignoreUntil`).
 */
export function validateOsvIgnores(text) {
  const problems = [];
  const uncommented = text
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n');
  const parts = uncommented.split(/\[\[IgnoredVulns\]\]/);
  for (let i = 1; i < parts.length; i += 1) {
    const body = parts[i].split(/\[\[/)[0];
    const id = /(?:^|\n)\s*id\s*=\s*"([^"]+)"/.exec(body)?.[1];
    const reason = /(?:^|\n)\s*reason\s*=\s*"([^"]+)"/.exec(body)?.[1];
    const until = /(?:^|\n)\s*(?:effectiveUntil|ignoreUntil)\s*=\s*"?(\d{4}-\d{2}-\d{2})"?/.exec(body)?.[1];
    const label = id || `entry ${i}`;
    if (!id) problems.push(`${label}: missing id`);
    if (!reason || !reason.trim()) problems.push(`${label}: missing reason`);
    if (!until) problems.push(`${label}: missing expiry date (effectiveUntil)`);
  }
  return problems;
}

export function isZeroSha(sha) {
  return !sha || /^0+$/.test(sha);
}

export function loadGithubEvent() {
  const path = process.env.GITHUB_EVENT_PATH;
  if (!path || !existsSync(path)) return {};
  return readJson(path, {});
}

/** Materialise a path from `revision` into `destDir`. Returns the written path, or null if absent. */
export function extractFromRevision(revision, filePath, destDir) {
  mkdirSync(destDir, { recursive: true });
  try {
    const content = execFileSync('git', ['show', `${revision}:${filePath}`], { encoding: 'utf8' });
    const dest = join(destDir, basename(filePath) === filePath ? filePath : filePath.replaceAll('/', '__'));
    writeFileSync(dest, content);
    return dest;
  } catch {
    return null;
  }
}

export function resolveTool(name) {
  const fromEnv = process.env[`${name.toUpperCase().replaceAll('-', '_')}_BIN`];
  if (fromEnv) return fromEnv;
  const local = join(toolsDir(), name);
  if (existsSync(local)) return local;
  return name;
}

export function ensureDir(path) {
  mkdirSync(path, { recursive: true });
  return path;
}

export function relativeToRoot(path) {
  return relative(resolve(repoRoot()), resolve(path));
}
