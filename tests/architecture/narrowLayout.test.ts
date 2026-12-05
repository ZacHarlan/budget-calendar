import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, test } from 'vitest';

/**
 * Two layout rules a narrow window depends on (the app's window can be 360px
 * wide). Found by a UI audit on 2026-11-26: at phone width five pages
 * scrolled sideways as a whole.
 */
const root = join(import.meta.dirname, '../..');
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : path.endsWith('.tsx') ? [path] : [];
  });
const components = files(join(root, 'src/components')).map((path) => ({ path: relative(root, path), lines: readFileSync(path, 'utf8').split('\n') }));

describe('layout that holds in a narrow window', () => {
  test('a grid states its columns from the smallest size up', () => {
    // With columns named only from a breakpoint up ("grid lg:grid-cols-2"), the single column below it is as
    // wide as its widest content — a long payee name pushed the whole page sideways. grid-cols-1 can shrink.
    const problems = components.flatMap(({ path, lines }) =>
      lines.flatMap((line, i) =>
        [...line.matchAll(/className="([^"{}]*)"/g)].flatMap(([, classes]) => {
          const names = classes!.split(/\s+/);
          const fromBreakpoint = names.some((name) => /^(sm|md|lg|xl):grid-cols-/.test(name));
          return names.includes('grid') && fromBreakpoint && !names.some((name) => name.startsWith('grid-cols-')) ? [`${path}:${i + 1} — add grid-cols-1: "${classes}"`] : [];
        }),
      ),
    );
    expect(problems, problems.join('\n')).toEqual([]);
  });

  test('a table scrolls sideways in its own box, never the page', () => {
    const problems = components.flatMap(({ path, lines }) =>
      lines.flatMap((line, i) => {
        if (!line.trim().startsWith('<table')) return [];
        const before = lines.slice(0, i).reverse().find((earlier) => earlier.trim() !== '') ?? '';
        // "relative" too: a screen-reader-only label in a far column is absolutely positioned, and escapes a
        // scrolling box that isn't its containing block — it stretched the Subscriptions page by 73px.
        const classes = /className="([^"]*)"/.exec(before)?.[1]?.split(/\s+/) ?? [];
        return classes.includes('overflow-x-auto') && classes.includes('relative') ? [] : [`${path}:${i + 1} — wrap the table in <div className="relative overflow-x-auto">`];
      }),
    );
    expect(problems, problems.join('\n')).toEqual([]);
  });
});
