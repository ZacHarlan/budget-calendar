#!/usr/bin/env node
/**
 * Personal-data guard. The repository is meant to be shareable, so the
 * owner's real names, places, payees, lenders and account numbers must never
 * land in it — not in a fixture, a comment or a prompt.
 *
 * The words to keep out live in `.private-terms` at the repo root: gitignored,
 * so the list itself is never published. One term per line, matched
 * case-insensitively as a whole word (or phrase); `#` starts a comment; a line
 * starting with `!` is a path left out of the whole-tree scan (the owner's
 * private session log, say). Without the file nothing is checked — a fresh
 * clone has no private terms to protect.
 *
 *   node scripts/privateTerms.mjs              every tracked (and new) file, minus `!` paths
 *   node scripts/privateTerms.mjs --staged     lines being committed (no exclusions)
 *   node scripts/privateTerms.mjs --root DIR --terms FILE --no-excludes
 *                                              a whole other tree (the public export)
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function parseTerms(text) {
  const terms = [];
  const excludes = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('!')) excludes.push(line.slice(1).trim());
    else terms.push(line);
  }
  return { terms, excludes };
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every line of `text` that contains a term, with the term it contains. */
export function findPrivateTerms(text, terms) {
  if (terms.length === 0) return [];
  const patterns = terms.map((term) => ({ term, pattern: new RegExp(`(?<![\\p{L}\\p{N}])${escape(term)}(?![\\p{L}\\p{N}])`, 'iu') }));
  const hits = [];
  text.split('\n').forEach((line, index) => {
    for (const { term, pattern } of patterns) if (pattern.test(line)) hits.push({ lineNumber: index + 1, term });
  });
  return hits;
}

const MAX_BYTES = 2_000_000;

function main(argv) {
  const flag = (name) => argv.includes(name);
  const option = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const root = resolve(option('--root') ?? execFileSync('git', ['rev-parse', '--show-toplevel']).toString().trim());
  const termsFile = resolve(option('--terms') ?? join(root, '.private-terms'));
  if (!existsSync(termsFile)) {
    console.log('privacy ▸ no .private-terms file — nothing to check');
    return 0;
  }
  const { terms, excludes } = parseTerms(readFileSync(termsFile, 'utf8'));
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { maxBuffer: 64 * 1024 * 1024 }).toString();
  const found = [];

  if (flag('--staged')) {
    // Only what is being added: an old line elsewhere is the sweep's business.
    let file = '';
    let lineNumber = 0;
    for (const line of git('diff', '--cached', '-U0', '--no-color').split('\n')) {
      if (line.startsWith('+++ ')) file = line.slice(6);
      else if (line.startsWith('@@')) lineNumber = Number(/\+(\d+)/.exec(line)?.[1] ?? 0) - 1;
      else if (line.startsWith('+')) {
        lineNumber += 1;
        for (const hit of findPrivateTerms(line.slice(1), terms)) found.push({ file, lineNumber, term: hit.term });
      }
    }
  } else {
    const skip = new Set(flag('--no-excludes') ? [] : excludes);
    const files = git('ls-files', '--cached', '--others', '--exclude-standard').split('\n').filter((file) => file && !skip.has(file));
    for (const file of files) {
      const path = join(root, file);
      if (!existsSync(path) || statSync(path).size > MAX_BYTES) continue;
      for (const hit of findPrivateTerms(readFileSync(path, 'utf8'), terms)) found.push({ file, ...hit });
    }
  }

  if (found.length === 0) {
    console.log(`privacy ▸ clean (${terms.length} private terms)`);
    return 0;
  }
  console.log('❌ private terms found — replace them with invented names (see AGENTS.md → Invented data only):');
  for (const { file, lineNumber, term } of found) console.log(`   ${file}:${lineNumber}  "${term}"`);
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
