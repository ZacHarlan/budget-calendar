import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
// @ts-expect-error — a plain .mjs script, untyped on purpose (it runs with no build step).
import { committedLockfiles, gitleaksSummary, markdownTable, reduceGitleaks, reduceOsv, reduceSemgrep, validateOsvIgnores } from '../../scripts/security/findings.mjs';
// @ts-expect-error — plain .mjs script.
import { assetFor, sha256 } from '../../scripts/security/install.mjs';
// @ts-expect-error — plain .mjs script.
import { checkConclusion } from '../../scripts/security/publish-report.mjs';
// @ts-expect-error — plain .mjs script.
import { scanPlan } from '../../scripts/security/run-gitleaks.mjs';

const root = resolve(__dirname, '../..');

describe('security scan reducers', () => {
  test('Gitleaks findings keep only rule, file, line, and commit', () => {
    const reduced = reduceGitleaks([
      {
        RuleID: 'generic-api-key',
        File: 'tests/server/example.test.ts',
        StartLine: 12,
        Commit: 'abc123',
        Secret: 'SHOULD_NOT_APPEAR',
        Match: 'apiKey: SHOULD_NOT_APPEAR',
        Line: 'const apiKey = "SHOULD_NOT_APPEAR"',
      },
    ]);
    expect(reduced).toEqual([
      { rule: 'generic-api-key', file: 'tests/server/example.test.ts', line: 12, commit: 'abc123' },
    ]);
    expect(JSON.stringify(reduced)).not.toContain('SHOULD_NOT_APPEAR');
    expect(gitleaksSummary(reduced)).not.toContain('SHOULD_NOT_APPEAR');
  });

  test('OSV findings keep package, version, id, severity, and lockfile', () => {
    const reduced = reduceOsv({
      results: [
        {
          source: { path: resolve(root, 'package-lock.json'), type: 'lockfile' },
          packages: [
            {
              package: { name: 'left-pad', version: '1.0.0' },
              groups: [{ ids: ['GHSA-aaaa-bbbb-cccc'], aliases: ['GHSA-aaaa-bbbb-cccc'], max_severity: '7.5' }],
              vulnerabilities: [{ id: 'GHSA-aaaa-bbbb-cccc', details: 'long advisory text' }],
            },
          ],
        },
      ],
    });
    expect(reduced).toEqual([
      {
        id: 'GHSA-aaaa-bbbb-cccc',
        aliases: ['GHSA-aaaa-bbbb-cccc'],
        package: 'left-pad',
        version: '1.0.0',
        severity: '7.5',
        source: 'package-lock.json',
      },
    ]);
  });

  test('Semgrep findings keep rule, file, line, severity, and message', () => {
    expect(
      reduceSemgrep({
        results: [
          {
            check_id: 'javascript.lang.security.audit',
            path: 'server/app.ts',
            start: { line: 9 },
            extra: { severity: 'ERROR', message: 'Untrusted input reaches a command.' },
          },
        ],
      }),
    ).toEqual([
      {
        rule: 'javascript.lang.security.audit',
        file: 'server/app.ts',
        line: 9,
        severity: 'ERROR',
        message: 'Untrusted input reaches a command.',
      },
    ]);
  });

  test('markdown tables escape pipes', () => {
    expect(markdownTable(['A'], [['x|y']])).toContain('x\\|y');
  });
});

describe('lockfiles and OSV ignores', () => {
  test('the committed npm lockfile is found, including any future server or desktop lockfile names', () => {
    expect(committedLockfiles(root)).toContain('package-lock.json');
  });

  test('an ignore without a date or a reason is rejected', () => {
    expect(validateOsvIgnores('[[IgnoredVulns]]\nid = "GHSA-aaaa-bbbb-cccc"\n')).toEqual([
      'GHSA-aaaa-bbbb-cccc: missing reason',
      'GHSA-aaaa-bbbb-cccc: missing expiry date (effectiveUntil)',
    ]);
  });

  test('a dated, reasoned ignore is accepted', () => {
    expect(
      validateOsvIgnores(
        '[[IgnoredVulns]]\nid = "GHSA-aaaa-bbbb-cccc"\neffectiveUntil = 2027-03-01\nreason = "Does not apply to this app."\n',
      ),
    ).toEqual([]);
  });

  test('the checked-in osv-scanner.toml currently has no incomplete ignores', () => {
    expect(validateOsvIgnores(readFileSync(resolve(root, 'osv-scanner.toml'), 'utf8'))).toEqual([]);
  });
});

describe('pinned installer metadata', () => {
  test('Gitleaks and OSV-Scanner linux x64 assets are pinned with SHA-256', () => {
    const gitleaks = assetFor('gitleaks', 'linux-x64');
    const osv = assetFor('osv-scanner', 'linux-x64');
    expect(gitleaks.version).toBe('8.30.1');
    expect(gitleaks.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(osv.version).toBe('2.8.0');
    expect(osv.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(sha256(Buffer.from('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('Gitleaks scan range', () => {
  test('a pull request scans base..head and reads config from the base', () => {
    expect(
      scanPlan('pull_request', {
        pull_request: { base: { sha: 'aaa' }, head: { sha: 'bbb' } },
      }),
    ).toEqual({ mode: 'range', base: 'aaa', head: 'bbb', configFrom: 'aaa' });
  });

  test('a push to main scans the commits that arrived', () => {
    expect(scanPlan('push', { before: 'aaa' })).toMatchObject({
      mode: 'range',
      base: 'aaa',
      configFrom: 'aaa',
    });
  });
});

describe('findings check runs', () => {
  test('missing results or any finding fail the check', () => {
    expect(checkConclusion('success', { findings: [] }, 0)).toBe('success');
    expect(checkConclusion('success', { findings: [{}] }, 1)).toBe('failure');
    expect(checkConclusion('failure', null, 0)).toBe('failure');
  });
});

describe('security scan workflow', () => {
  const workflow = readFileSync(resolve(root, '.github/workflows/security-scan.yml'), 'utf8');

  test('runs on pull requests, pushes to main, and manual dispatch', () => {
    expect(workflow).toMatch(/pull_request:/);
    expect(workflow).toMatch(/branches: \[main\]/);
    expect(workflow).toMatch(/workflow_dispatch:/);
  });

  test('scanner jobs stay at contents: read and the report job can write checks', () => {
    expect(workflow).toMatch(/gitleaks:[\s\S]*permissions:\n\s+contents: read/);
    expect(workflow).toMatch(/osv:[\s\S]*permissions:\n\s+contents: read/);
    expect(workflow).toMatch(/semgrep:[\s\S]*permissions:\n\s+contents: read/);
    expect(workflow).toMatch(/report:[\s\S]*checks: write/);
    const report = readFileSync(resolve(root, 'scripts/security/publish-report.mjs'), 'utf8');
    expect(report).toContain('Gitleaks Findings');
    expect(report).toContain('OSV-Scanner Findings');
    expect(report).toContain('Semgrep Findings');
  });

  test('does not use paid scanners, app tokens, or organisation secrets', () => {
    expect(workflow).not.toMatch(/gitleaks-action|SEMGREP_APP_TOKEN|github\/codeql|GITHUB_ADVANCED_SECURITY/);
    expect(workflow).not.toMatch(/leeenterprises/);
  });

  test('existing CI and Release workflows are still present', () => {
    expect(readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8')).toContain('name: CI');
    expect(readFileSync(resolve(root, '.github/workflows/release.yml'), 'utf8')).toContain('name: Release');
  });
});
