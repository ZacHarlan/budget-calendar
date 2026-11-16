#!/usr/bin/env node
/**
 * Dead-export finder (drift detector, not a proof system).
 *
 * Collects every named export under src/ and flags names never mentioned in
 * any other file's import/re-export statements (tests count as usage).
 * src/types/ is exempt: it is the canonical shared-type contract and may
 * legitimately export shapes ahead of consumers.
 *
 * Allowlist: scripts/dead-exports-allowlist.txt — one "path:name" per line.
 * Trim it as features ship; a fat allowlist masks real dead code.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, sep } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|mts|mjs)$/.test(name)) out.push(full);
  }
  return out;
}

const srcFiles = walk(join(root, 'src'));
// Usage counts from anywhere that imports src/: tests and the server (which
// shares src/types and a few pure helpers) — otherwise those look dead.
const allFiles = [...srcFiles, ...walk(join(root, 'tests')), ...walk(join(root, 'server'))];
const rel = (f) => relative(root, f).split(sep).join('/');

// 1. Exported names per src file (skip src/types — canonical contract).
const exportRe =
  /^export\s+(?:async\s+)?(?:function|const|let|class|interface|type|enum)\s+([A-Za-z0-9_$]+)|^export\s+(?:type\s+)?\{([^}]+)\}/gm;
const exported = []; // { file, name }
for (const file of srcFiles) {
  if (rel(file).startsWith('src/types/')) continue;
  if (/\.(test|spec)\.(ts|tsx)$/.test(file)) continue;
  const source = readFileSync(file, 'utf8');
  for (const match of source.matchAll(exportRe)) {
    if (match[1]) exported.push({ file: rel(file), name: match[1] });
    else if (match[2]) {
      for (const piece of match[2].split(',')) {
        const name = piece.trim().replace(/^type\s+/, '').split(/\s+as\s+/).pop()?.trim();
        if (name) exported.push({ file: rel(file), name });
      }
    }
  }
}

// 2. Names referenced in import / re-export statements anywhere else.
const usedBy = new Map(); // name -> Set of files using it
const importRe = /(?:import|export)\s+(?:type\s+)?\{([^}]+)\}\s+from|import\s+(?:type\s+)?([A-Za-z0-9_$]+)\s+from/g;
for (const file of allFiles) {
  const source = readFileSync(file, 'utf8');
  for (const match of source.matchAll(importRe)) {
    const names = match[1]
      ? match[1]
          .split(',')
          .map((piece) => piece.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]?.trim())
      : [match[2]];
    for (const name of names) {
      if (!name) continue;
      if (!usedBy.has(name)) usedBy.set(name, new Set());
      usedBy.get(name).add(rel(file));
    }
  }
}

// 3. Allowlist.
let allowlist = new Set();
try {
  allowlist = new Set(
    readFileSync(join(root, 'scripts/dead-exports-allowlist.txt'), 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#')),
  );
} catch {
  /* no allowlist file — fine */
}

const dead = exported.filter(({ file, name }) => {
  if (allowlist.has(`${file}:${name}`)) return false;
  const users = usedBy.get(name);
  if (!users) return true;
  return [...users].every((user) => user === file); // only self-references
});

if (dead.length > 0) {
  console.error('❌ Dead exports (exported but never imported elsewhere):');
  for (const { file, name } of dead) console.error(`   - ${file}: ${name}`);
  console.error('   FIX: delete the export, use it, or (with justification) add "file:name" to scripts/dead-exports-allowlist.txt');
  process.exit(1);
}
console.log(`✅ No dead exports (${exported.length} exports checked, allowlist: ${allowlist.size})`);
