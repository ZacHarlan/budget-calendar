#!/usr/bin/env node
/**
 * Download a pinned Gitleaks or OSV-Scanner release and refuse it unless the
 * SHA-256 matches scripts/security/pins.json.
 *
 *   node scripts/security/install.mjs gitleaks
 *   node scripts/security/install.mjs osv-scanner
 */
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { platformKey, toolsDir } from './findings.mjs';

const pins = JSON.parse(readFileSync(new URL('./pins.json', import.meta.url), 'utf8'));

const TOOLS = {
  gitleaks: {
    pin: pins.gitleaks,
    url: (file, version) => `https://github.com/gitleaks/gitleaks/releases/download/v${version}/${file}`,
  },
  'osv-scanner': {
    pin: pins.osvScanner,
    url: (file, version) => `https://github.com/google/osv-scanner/releases/download/v${version}/${file}`,
  },
};

export function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export function assetFor(toolName, platform = platformKey()) {
  const tool = TOOLS[toolName];
  if (!tool) throw new Error(`unknown tool: ${toolName}`);
  const asset = tool.pin.assets[platform];
  if (!asset) throw new Error(`${toolName} ${tool.pin.version} has no pinned asset for ${platform}`);
  return { ...asset, version: tool.pin.version, url: tool.url(asset.file, tool.pin.version) };
}

async function download(url) {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) throw new Error(`download failed (${response.status})`);
  return Buffer.from(await response.arrayBuffer());
}

export async function installTool(toolName, destDir = toolsDir()) {
  const asset = assetFor(toolName);
  mkdirSync(destDir, { recursive: true });
  const archivePath = join(destDir, asset.file);
  const bytes = await download(asset.url);
  const digest = sha256(bytes);
  if (digest !== asset.sha256) {
    throw new Error(`${asset.file} SHA-256 mismatch`);
  }
  writeFileSync(archivePath, bytes);
  const binaryPath = join(destDir, asset.binary);
  if (asset.archive === 'tar.gz') {
    execFileSync('tar', ['-xzf', archivePath, '-C', destDir, asset.binary]);
  } else {
    writeFileSync(binaryPath, bytes);
  }
  chmodSync(binaryPath, 0o755);
  return binaryPath;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const toolName = process.argv[2];
  if (!toolName) {
    console.error('usage: node scripts/security/install.mjs gitleaks|osv-scanner');
    process.exit(2);
  }
  installTool(toolName)
    .then((path) => {
      console.log(`installed ${toolName} at ${path}`);
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : 'install failed');
      process.exit(1);
    });
}
