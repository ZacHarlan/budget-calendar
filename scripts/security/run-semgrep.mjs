#!/usr/bin/env node
/**
 * Run the free Semgrep CLI over the TypeScript/React app, server, and desktop
 * code. No app token is read or required. Any finding fails the job.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendSummary,
  readJson,
  reduceSemgrep,
  repoRoot,
  resolveTool,
  resultsDir,
  semgrepSummary,
  writeJson,
} from './findings.mjs';

const CONFIGS = ['p/javascript', 'p/typescript', 'p/react', 'p/nodejs'];
const TARGETS = ['src', 'server', 'desktop', 'scripts', 'tests'];

function main() {
  const root = repoRoot();
  process.chdir(root);
  const temp = mkdtempSync(join(tmpdir(), 'semgrep-'));
  const rawReport = join(temp, 'raw.json');
  try {
    const args = [
      'scan',
      '--metrics=off',
      '--disable-version-check',
      '--error',
      '--json',
      '--output', rawReport,
      ...CONFIGS.flatMap((config) => ['--config', config]),
      ...TARGETS,
    ];
    const result = spawnSync(resolveTool('semgrep'), args, {
      encoding: 'utf8',
      env: { ...process.env, SEMGREP_SEND_METRICS: 'off' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (result.error) {
      console.error('Semgrep could not be started.');
      process.exit(1);
    }
    if (result.status !== 0 && result.status !== 1) {
      const detail = (result.stderr || result.stdout || '').trim().split('\n').slice(-12).join('\n');
      console.error(`Semgrep failed with exit code ${result.status}.`);
      if (detail) console.error(detail);
      process.exit(result.status ?? 1);
    }

    const findings = reduceSemgrep(readJson(rawReport, { results: [] }));
    writeJson(join(resultsDir(), 'semgrep-findings.json'), { tool: 'semgrep', findings });
    const summary = semgrepSummary(findings);
    appendSummary(summary);
    process.stdout.write(summary);
    if (findings.length > 0) process.exitCode = 1;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

main();
