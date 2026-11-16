import { describe, expect, test } from 'vitest';
import { panelPosition } from '../../src/components/search/panelPosition';

const WIDTH = 544;
const box = (left: number, width = 208, bottom = 60) => ({ left, right: left + width, bottom });
const onScreen = (p: { left: number; width: number }, viewport: number) => p.left >= 0 && p.left + p.width <= viewport;

describe('panelPosition — the search results panel always stays on screen', () => {
  test('box at the far right of a wide window: right-aligned to the box', () => {
    const p = panelPosition(box(1180), 1400, 900, WIDTH);
    expect(p).toMatchObject({ left: 1388 - WIDTH, width: WIDTH, top: 64 });
  });

  test('REGRESSION: box wrapped to the LEFT of its row — the panel slides right instead of running off the left edge', () => {
    // Right-aligning here would put the panel at left = 228 − 544 = −316px.
    const p = panelPosition(box(20), 1000, 800, WIDTH);
    expect(p.left).toBe(12);
    expect(onScreen(p, 1000)).toBe(true);
  });

  test('box hard against the right edge: kept inside the right margin', () => {
    const p = panelPosition(box(900, 208), 1000, 800, WIDTH);
    expect(p.left + p.width).toBeLessThanOrEqual(1000 - 12);
    expect(onScreen(p, 1000)).toBe(true);
  });

  test('phone-width screen: the panel shrinks to fit rather than overflowing', () => {
    const p = panelPosition(box(16, 176), 390, 844, WIDTH);
    expect(p).toMatchObject({ left: 12, width: 366 });
    expect(onScreen(p, 390)).toBe(true);
  });

  test('height is capped to the room below the box, with a usable minimum', () => {
    expect(panelPosition(box(100, 208, 60), 1200, 700, WIDTH).maxHeight).toBe(700 - 64 - 12);
    expect(panelPosition(box(100, 208, 680), 1200, 700, WIDTH).maxHeight).toBe(160);
  });

  test('stays on screen wherever the box is, at any window width', () => {
    for (const viewport of [320, 390, 768, 1024, 1440, 2560]) {
      for (let left = 0; left <= viewport - 100; left += 37) {
        const p = panelPosition(box(left, 176), viewport, 800, WIDTH);
        expect(onScreen(p, viewport), `viewport ${viewport}, box at ${left}`).toBe(true);
      }
    }
  });
});
