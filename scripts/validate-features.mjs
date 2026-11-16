#!/usr/bin/env node
/**
 * Validates feature_list.json: parseable JSON, required fields, unique ids.
 * Usage:
 *   node scripts/validate-features.mjs            # validate, exit 1 on problems
 *   node scripts/validate-features.mjs --summary  # print "total/passing/failing" line
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const file = join(root, 'feature_list.json');

const REQUIRED = ['id', 'category', 'description', 'verification', 'priority', 'passes'];
const errors = [];
let features = [];

try {
  features = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(features)) errors.push('feature_list.json must be a JSON array');
} catch (error) {
  errors.push(`feature_list.json is not valid JSON: ${error.message}`);
}

if (errors.length === 0) {
  const seen = new Set();
  features.forEach((feature, index) => {
    for (const key of REQUIRED) {
      if (!(key in feature)) errors.push(`entry ${index} (${feature.id ?? '?'}) missing "${key}"`);
    }
    if (typeof feature.priority !== 'number') errors.push(`entry ${index} (${feature.id}) priority must be a number`);
    if (typeof feature.passes !== 'boolean') errors.push(`entry ${index} (${feature.id}) passes must be a boolean`);
    if (seen.has(feature.id)) errors.push(`duplicate feature id "${feature.id}"`);
    seen.add(feature.id);
  });
}

if (process.argv.includes('--summary')) {
  if (errors.length > 0) {
    console.log(`INVALID (${errors.length} problems)`);
    process.exit(1);
  }
  const passing = features.filter((f) => f.passes).length;
  console.log(`${features.length} total · ${passing} passing · ${features.length - passing} failing`);
  process.exit(0);
}

if (errors.length > 0) {
  console.error('❌ feature_list.json is invalid:');
  for (const error of errors) console.error(`   - ${error}`);
  process.exit(1);
}
console.log(`✅ feature_list.json valid — ${features.length} features, ids unique`);
