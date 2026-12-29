// How large the sheets are drawn, and where each then stands in the scroll. Pure.
import type { Layout } from '../pdf/layout';
import { GAP } from './contain';

/** Space beside the sheets. */
export const PAD = 12;
/** A sheet fitted to the width is not made wider than is good to read. */
export const MAX_FIT = 880;

/**
 * How much the document is scaled for its widest sheet to fill the view at `zoom` 1.
 * It is scaled and never set again: lines break where they do on paper.
 */
export function fitScale(viewWidth: number, sheetWidth: number, zoom: number): number {
  if (!(sheetWidth > 0)) return 1;
  const fit = Math.max(1, Math.min(viewWidth - 2 * PAD, MAX_FIT));
  return (fit * zoom) / sheetWidth;
}

/** The sheets one under the other at `scale`, the gaps between them as wide as ever. */
export function layoutSheets(heights: number[], width: number, scale: number, gap = GAP): Layout {
  const tops: number[] = [];
  const scaled: number[] = [];
  let y = gap;
  for (const natural of heights) {
    const height = Math.max(1, natural * scale);
    tops.push(y);
    scaled.push(height);
    y += height + gap;
  }
  return { width: width * scale, tops, heights: scaled, total: y };
}
