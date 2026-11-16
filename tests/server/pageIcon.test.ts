import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const root = join(import.meta.dirname, '../..');

test('REGRESSION: the page names its icon, and the file is there to be served', () => {
  // With no icon named, every browser asked for /favicon.ico, got a 404 (an error in the console on
  // every page load) and showed a blank tab. Vite copies public/ into the built app as it is.
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  const href = /<link rel="icon"[^>]* href="\/([^"]+)"/.exec(html)?.[1];
  expect(href, 'index.html has no <link rel="icon">').toBeDefined();
  expect(existsSync(join(root, 'public', href!)), `public/${href} is missing`).toBe(true);
  // The same picture as the app's own icon.
  expect(readFileSync(join(root, 'public', href!), 'utf8')).toBe(readFileSync(join(root, 'build/icon.svg'), 'utf8'));
});
