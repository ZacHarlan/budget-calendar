#!/usr/bin/env node
/**
 * Scan commits added by the pull request or push. Raw Gitleaks output is
 * written to a temporary report, reduced to rule/file/line/commit, then
 * discarded so secret values never reach logs or artifacts.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appendSummary,
  extractFromRevision,
  gitleaksSummary,
  isZeroSha,
  loadGithubEvent,
  readJson,
  reduceGitleaks,
  repoRoot,
  resolveTool,
  resultsDir,
  writeJson,
} from './findings.mjs';

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

function ensureCommit(sha) {
  if (isZeroSha(sha)) return;
  try {
    git(['cat-file', '-e', `${sha}^{commit}`]);
  } catch {
    execFileSync('git', ['fetch', '--no-tags', 'origin', sha], { stdio: 'ignore' });
  }
}

export function scanPlan(eventName = process.env.GITHUB_EVENT_NAME, event = loadGithubEvent()) {
  const head = event?.pull_request?.head?.sha || process.env.GITHUB_SHA || git(['rev-parse', 'HEAD']);
  if (eventName === 'pull_request' || eventName === 'pull_request_target') {
    return { mode: 'range', base: event.pull_request.base.sha, head, configFrom: event.pull_request.base.sha };
  }
  if (eventName === 'push') {
    const before = event.before;
    if (isZeroSha(before)) return { mode: 'commit', head, configFrom: null };
    return { mode: 'range', base: before, head, configFrom: before };
  }
  return { mode: 'history', head, configFrom: null };
}

function logOpts(plan) {
  if (plan.mode === 'range') return `--remerge-diff ${plan.base}..${plan.head}`;
  if (plan.mode === 'commit') return `--remerge-diff -1 ${plan.head}`;
  return '--remerge-diff --full-history --all';
}

function prepareBaseFiles(plan, temp) {
  const configDest = join(temp, 'gitleaks.toml');
  const ignoreDest = join(temp, 'gitleaksignore');
  if (plan.configFrom) {
    ensureCommit(plan.configFrom);
    const config = extractFromRevision(plan.configFrom, '.gitleaks.toml', temp);
    const ignore = extractFromRevision(plan.configFrom, '.gitleaksignore', temp);
    if (config) writeFileSync(configDest, readFileSync(config, 'utf8'));
    else writeFileSync(configDest, '[extend]\nuseDefault = true\n');
    writeFileSync(ignoreDest, ignore ? readFileSync(ignore, 'utf8') : '');
    return {
      config: configDest,
      ignore: ignoreDest,
    };
  }
  return { config: null, ignore: null };
}

function main() {
  const root = repoRoot();
  process.chdir(root);
  const plan = scanPlan();
  if (plan.mode === 'range') {
    ensureCommit(plan.base);
    ensureCommit(plan.head);
  }

  const temp = mkdtempSync(join(tmpdir(), 'gitleaks-'));
  const rawReport = join(temp, 'raw.json');
  const rawLog = join(temp, 'raw.log');
  try {
    const files = prepareBaseFiles(plan, temp);
    const args = [
      'git',
      '--redact',
      '--no-banner',
      '--no-color',
      '--report-format', 'json',
      '--report-path', rawReport,
      '--log-opts', logOpts(plan),
    ];
    if (files.config) args.push('--config', files.config);
    if (files.ignore) args.push('--gitleaks-ignore-path', files.ignore);
    args.push(root);

    const result = spawnSync(resolveTool('gitleaks'), args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    writeFileSync(rawLog, `${result.stdout ?? ''}${result.stderr ?? ''}`);

    if (result.error) {
      console.error('Gitleaks could not be started.');
      process.exitCode = 1;
      return;
    }
    if (result.status !== 0 && result.status !== 1) {
      console.error(`Gitleaks failed with exit code ${result.status}.`);
      process.exitCode = result.status ?? 1;
      return;
    }

    const findings = reduceGitleaks(readJson(rawReport, []));
    const out = join(resultsDir(), 'gitleaks-findings.json');
    writeJson(out, { tool: 'gitleaks', findings });
    const summary = gitleaksSummary(findings);
    appendSummary(summary);
    process.stdout.write(summary);
    if (findings.length > 0) process.exitCode = 1;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
