#!/usr/bin/env node
/**
 * Scan every committed dependency lockfile with OSV-Scanner. Ignores in
 * osv-scanner.toml must be dated and reasoned.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendSummary,
  committedLockfiles,
  osvSummary,
  readJson,
  reduceOsv,
  repoRoot,
  resolveTool,
  resultsDir,
  validateOsvIgnores,
  writeJson,
} from './findings.mjs';

function main() {
  const root = repoRoot();
  process.chdir(root);

  const configPath = join(root, 'osv-scanner.toml');
  if (existsSync(configPath)) {
    const problems = validateOsvIgnores(readFileSync(configPath, 'utf8'));
    if (problems.length > 0) {
      console.error('osv-scanner.toml ignores must be dated and reasoned:');
      for (const problem of problems) console.error(`- ${problem}`);
      process.exit(1);
    }
  }

  const lockfiles = committedLockfiles(root);
  if (lockfiles.length === 0) {
    console.error('No committed dependency lockfiles found.');
    process.exit(1);
  }

  const temp = mkdtempSync(join(tmpdir(), 'osv-'));
  const rawReport = join(temp, 'raw.json');
  try {
    const args = ['scan', 'source', '--format', 'json', '--output-file', rawReport];
    if (existsSync(configPath)) args.push('--config', configPath);
    for (const lockfile of lockfiles) args.push('--lockfile', lockfile);

    const result = spawnSync(resolveTool('osv-scanner'), args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (result.error) {
      console.error('OSV-Scanner could not be started.');
      process.exit(1);
    }
    if (result.status !== 0 && result.status !== 1) {
      const detail = (result.stderr || result.stdout || '').trim().split('\n').slice(-8).join('\n');
      console.error(`OSV-Scanner failed with exit code ${result.status}.`);
      if (detail) console.error(detail);
      process.exit(result.status ?? 1);
    }

    const findings = reduceOsv(readJson(rawReport, { results: [] }));
    writeJson(join(resultsDir(), 'osv-findings.json'), { tool: 'osv-scanner', lockfiles, findings });
    const summary = osvSummary(findings, lockfiles);
    appendSummary(summary);
    process.stdout.write(summary);
    if (findings.length > 0) process.exitCode = 1;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

main();
