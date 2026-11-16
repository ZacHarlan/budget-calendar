/** Where an anchored floating panel goes so that it always stays on screen. */
export interface PanelPosition {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
}

interface AnchorRect {
  left: number;
  right: number;
  bottom: number;
}

const MARGIN = 12;
const GAP = 4;
const MIN_HEIGHT = 160;

/**
 * Places a panel just below its anchor, right-aligned to it when that fits
 * and otherwise slid sideways — never past either edge of the viewport. The
 * panel shrinks on narrow screens and its height is capped to the room below.
 * Pure (no DOM) so the geometry is unit-tested; jsdom does no layout.
 */
export function panelPosition(anchor: AnchorRect, viewportWidth: number, viewportHeight: number, preferredWidth: number): PanelPosition {
  const width = Math.max(0, Math.min(preferredWidth, viewportWidth - MARGIN * 2));
  const rightAligned = anchor.right - width;
  const left = Math.min(Math.max(rightAligned, MARGIN), Math.max(MARGIN, viewportWidth - width - MARGIN));
  const top = anchor.bottom + GAP;
  return { top, left, width, maxHeight: Math.max(MIN_HEIGHT, viewportHeight - top - MARGIN) };
}
