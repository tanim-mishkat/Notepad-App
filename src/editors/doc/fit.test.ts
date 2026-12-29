import { describe, expect, it } from 'vitest';
import { anchorAt, offsetOf } from '../pdf/layout';
import { fitScale, layoutSheets, MAX_FIT, PAD } from './fit';

/** A4 at 96 pixels to the inch. */
const A4 = 793.7;

describe('fitScale', () => {
  it('fits the sheet to a phone, scaling and never setting it again', () => {
    expect(fitScale(360, A4, 1)).toBeCloseTo((360 - 2 * PAD) / A4, 6);
    expect(fitScale(390, A4, 1) * A4).toBeCloseTo(366, 6);
  });

  it('stops growing where a line is long enough to read', () => {
    expect(fitScale(1280, A4, 1) * A4).toBeCloseTo(MAX_FIT, 6);
    expect(fitScale(4000, A4, 1)).toBe(fitScale(1280, A4, 1));
  });

  it('multiplies by the zoom', () => {
    expect(fitScale(390, A4, 2)).toBeCloseTo(2 * fitScale(390, A4, 1), 9);
    expect(fitScale(390, A4, 0.5)).toBeCloseTo(0.5 * fitScale(390, A4, 1), 9);
  });

  it('fits the widest sheet, so a page on its side is not cut off', () => {
    const landscape = 1122.5;
    expect(fitScale(390, landscape, 1) * landscape).toBeCloseTo(366, 6);
    expect(fitScale(390, landscape, 1)).toBeLessThan(fitScale(390, A4, 1));
  });

  it('has an answer before anything is measured, and in no room at all', () => {
    expect(fitScale(390, 0, 1)).toBe(1);
    expect(fitScale(390, NaN, 1)).toBe(1);
    expect(fitScale(0, A4, 1)).toBeGreaterThan(0);
  });
});

describe('layoutSheets', () => {
  it('stands the sheets one under the other, the gaps as wide whatever the scale', () => {
    const layout = layoutSheets([1000, 500], 800, 0.5);
    expect(layout).toEqual({ width: 400, tops: [12, 524], heights: [500, 250], total: 786 });
    const zoomed = layoutSheets([1000, 500], 800, 2);
    expect(zoomed.tops[1]! - (zoomed.tops[0]! + zoomed.heights[0]!)).toBe(12);
  });

  it('is only its margin for a document not drawn yet', () => {
    expect(layoutSheets([], 0, 1)).toEqual({ width: 0, tops: [], heights: [], total: 12 });
  });

  it('keeps a place through a zoom: the same sheet, as far down it', () => {
    const heights = [1122.5, 1122.5, 793.7];
    const before = layoutSheets(heights, A4, fitScale(390, A4, 1));
    const after = layoutSheets(heights, A4, fitScale(390, A4, 2.5));
    const anchor = anchorAt(before, before.tops[1]! + before.heights[1]! / 4);
    expect(anchor.page).toBe(1);
    expect(anchor.part).toBeCloseTo(0.25, 9);
    expect(offsetOf(after, anchor)).toBeCloseTo(after.tops[1]! + after.heights[1]! / 4, 6);
  });
});
