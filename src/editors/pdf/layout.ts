// Where pages sit in the scroll, and which of them are near enough to draw. Pure.
import type { Size } from './engine';

export interface Layout {
  width: number;
  /** Top of each page, and of the end. */
  tops: number[];
  heights: number[];
  total: number;
}

export const GAP = 12;

/** Every page as wide as `width`, one under the other; heights follow their shapes. */
export function layoutPages(pages: Size[], width: number, gap = GAP): Layout {
  const tops: number[] = [];
  const heights: number[] = [];
  let y = gap;
  for (const page of pages) {
    const height = Math.max(1, Math.round((width * page.height) / page.width));
    tops.push(y);
    heights.push(height);
    y += height + gap;
  }
  return { width, tops, heights, total: y };
}

/** The page at `y`, or the nearest one; a gap belongs to the page above it. */
export function pageAt({ tops }: Layout, y: number): number {
  let low = 0;
  let high = tops.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (tops[middle]! <= y) low = middle;
    else high = middle - 1;
  }
  return Math.max(0, low);
}

/** First and last page within `margin` of what is seen; `[0, -1]` when there are none. */
export function windowOf(
  layout: Layout,
  top: number,
  height: number,
  margin: number,
): [number, number] {
  const count = layout.tops.length;
  if (!count) return [0, -1];
  const first = pageAt(layout, top - margin);
  let last = pageAt(layout, top + height + margin);
  // The page that only begins below the edge is not in it.
  if (last > first && layout.tops[last]! > top + height + margin) last--;
  return [first, last];
}

/** A place in the document that survives a new layout: a page and how far down it. */
export interface Anchor {
  page: number;
  /** 0 at the page's top, 1 at its bottom; outside that in the gaps. */
  part: number;
}

export function anchorAt(layout: Layout, y: number): Anchor {
  const page = pageAt(layout, y);
  return { page, part: (y - layout.tops[page]!) / layout.heights[page]! };
}

export const offsetOf = (layout: Layout, { page, part }: Anchor): number =>
  layout.tops[page]! + part * layout.heights[page]!;

/** First and last tile of a grid of equal rows within `margin` of what is seen. */
export function gridWindow(
  count: number,
  columns: number,
  rowHeight: number,
  top: number,
  height: number,
  margin: number,
): [number, number] {
  if (!count || columns < 1 || rowHeight <= 0) return [0, -1];
  const rows = Math.ceil(count / columns);
  const firstRow = Math.min(rows - 1, Math.max(0, Math.floor((top - margin) / rowHeight)));
  const lastRow = Math.min(rows - 1, Math.max(0, Math.floor((top + height + margin) / rowHeight)));
  return [firstRow * columns, Math.min(count, (lastRow + 1) * columns) - 1];
}

/**
 * Where in the order a tile dropped at `x`, `y` of the grid goes: before the tile whose
 * left half it is over, after the one whose right half. 0 to `count`.
 */
export function dropIndex(
  x: number,
  y: number,
  columns: number,
  tileWidth: number,
  rowHeight: number,
  count: number,
): number {
  if (!count || columns < 1) return 0;
  const rows = Math.ceil(count / columns);
  const row = Math.min(rows - 1, Math.max(0, Math.floor(y / rowHeight)));
  const column = Math.min(columns, Math.max(0, Math.round(x / tileWidth)));
  return Math.min(count, row * columns + column);
}

export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 5;
export const clampZoom = (zoom: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
/** One step of the keys and buttons, landing on round numbers. */
export const zoomStep = (zoom: number, by: 1 | -1) =>
  clampZoom(Math.round((by > 0 ? zoom * 1.25 : zoom / 1.25) * 20) / 20);
