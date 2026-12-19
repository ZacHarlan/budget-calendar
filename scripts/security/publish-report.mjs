#!/usr/bin/env node
/**
 * Publish reduced scanner results as job-summary tables and as check runs
 * named "Gitleaks Findings", "OSV-Scanner Findings", and "Semgrep Findings".
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appendSummary,
  gitleaksSummary,
  osvSummary,
  readJson,
  repoRoot,
  semgrepSummary,
} from './findings.mjs';

const CHECKS = [
  {
    name: 'Gitleaks Findings',
    file: 'gitleaks-findings.json',
    job: process.env.GITLEAKS_JOB,
    summary: (data) => gitleaksSummary(data?.findings ?? []),
    count: (data) => data?.findings?.length ?? 0,
  },
  {
    name: 'OSV-Scanner Findings',
    file: 'osv-findings.json',
    job: process.env.OSV_JOB,
    summary: (data) => osvSummary(data?.findings ?? [], data?.lockfiles ?? []),
    count: (data) => data?.findings?.length ?? 0,
  },
  {
    name: 'Semgrep Findings',
    file: 'semgrep-findings.json',
    job: process.env.SEMGREP_JOB,
    summary: (data) => semgrepSummary(data?.findings ?? []),
    count: (data) => data?.findings?.length ?? 0,
  },
];

export function checkConclusion(jobResult, data, count) {
  if (!data) return 'failure';
  if (count > 0) return 'failure';
  if (jobResult && jobResult !== 'success') return 'failure';
  return 'success';
}

async function createCheckRun({ name, conclusion, title, summary }) {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  const sha = process.env.HEAD_SHA || process.env.GITHUB_SHA;
  if (!token || !repo || !sha) {
    throw new Error('GITHUB_TOKEN, GITHUB_REPOSITORY, and HEAD_SHA are required to publish check runs');
  }
  const response = await fetch(`https://api.github.com/repos/${repo}/check-runs`, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'budget-calendar-security-scan',
    },
    body: JSON.stringify({
      name,
      head_sha: sha,
      status: 'completed',
      conclusion,
      output: {
        title,
        summary: summary.slice(0, 65000),
      },
    }),
  });
  if (!response.ok) {
    throw new Error(`check run ${name} failed (${response.status})`);
  }
}

async function main() {
  const root = repoRoot();
  const dir = join(root, 'security-results');
  let failed = false;

  for (const check of CHECKS) {
    const path = join(dir, check.file);
    const data = existsSync(path) ? readJson(path, null) : null;
    const count = data ? check.count(data) : 0;
    const conclusion = checkConclusion(check.job, data, count);
    const summary = data
      ? check.summary(data)
      : `## ${check.name}\n\nNo reduced results were produced.\n`;
    appendSummary(summary);
    process.stdout.write(summary);
    const title = !data
      ? 'Scan results missing'
      : count === 0
        ? 'No findings'
        : `${count} finding(s)`;
    await createCheckRun({ name: check.name, conclusion, title, summary });
    if (conclusion !== 'success') failed = true;
  }

  if (failed) process.exitCode = 1;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : 'report failed');
    process.exit(1);
  });
}
