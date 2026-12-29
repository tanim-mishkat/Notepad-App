import { describe, expect, it } from 'vitest';
import {
  anchorAt,
  clampZoom,
  dropIndex,
  GAP,
  gridWindow,
  layoutPages,
  offsetOf,
  pageAt,
  windowOf,
  zoomStep,
} from './layout';

const A4 = { width: 595, height: 842 };
const WIDE = { width: 842, height: 595 };
const SLIDE = { width: 960, height: 540 };

/** A small generator, so a failure can be run again. */
function random(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

describe('layoutPages', () => {
  it('gives every page the width, and a height of its own shape', () => {
    const layout = layoutPages([A4, WIDE, SLIDE], 400);
    expect(layout.heights).toEqual([566, 283, 225]);
    expect(layout.tops).toEqual([GAP, GAP + 566 + GAP, GAP + 566 + GAP + 283 + GAP]);
    expect(layout.total).toBe(layout.tops[2]! + 225 + GAP);
  });

  it('has room for nothing but the gap when there are no pages', () => {
    expect(layoutPages([], 400)).toMatchObject({ tops: [], total: GAP });
  });
});

describe('windowOf', () => {
  const next = random(7);
  const shapes = [A4, WIDE, SLIDE, { width: 300, height: 2000 }];

  it('mounts exactly the pages that touch what is seen and its margin', () => {
    for (let round = 0; round < 300; round++) {
      const pages = Array.from(
        { length: 1 + Math.floor(next() * 40) },
        () => shapes[Math.floor(next() * shapes.length)]!,
      );
      const layout = layoutPages(pages, 200 + Math.floor(next() * 600));
      const height = 300 + Math.floor(next() * 700);
      const margin = Math.floor(next() * 500);
      const top = Math.floor(next() * (layout.total + 400)) - 200;

      // The plain way: every page whose box, with the gap under it, crosses the band.
      const [low, high] = [top - margin, top + height + margin];
      const touching = pages.flatMap((_, i) =>
        layout.tops[i]! <= high && layout.tops[i]! + layout.heights[i]! + GAP > low ? [i] : [],
      );
      const [first, last] = windowOf(layout, top, height, margin);
      const mounted = Array.from({ length: last - first + 1 }, (_, i) => first + i);
      // Past either end, the nearest page stays mounted.
      const expected = touching.length ? touching : [top < 0 ? 0 : pages.length - 1];
      expect(mounted).toEqual(expected);
    }
  });

  it('mounts a handful of a 500-page file', () => {
    const layout = layoutPages(Array<typeof A4>(500).fill(A4), 360);
    const [first, last] = windowOf(layout, layout.tops[250]!, 700, 700);
    expect(first).toBe(248);
    expect(last - first).toBeLessThan(7);
  });

  it('mounts nothing of an empty file', () => {
    expect(windowOf(layoutPages([], 300), 0, 500, 100)).toEqual([0, -1]);
  });
});

describe('pageAt and anchors', () => {
  const layout = layoutPages([A4, WIDE, A4], 400);

  it('gives a gap to the page above it', () => {
    expect(pageAt(layout, -50)).toBe(0);
    expect(pageAt(layout, layout.tops[1]! - 1)).toBe(0);
    expect(pageAt(layout, layout.tops[1]!)).toBe(1);
    expect(pageAt(layout, layout.total + 500)).toBe(2);
  });

  it('keeps a place through a change of width', () => {
    const wide = layoutPages([A4, WIDE, A4], 800);
    const anchor = anchorAt(layout, layout.tops[1]! + layout.heights[1]! / 2);
    expect(anchor).toEqual({ page: 1, part: 0.5 });
    expect(offsetOf(wide, anchor)).toBeCloseTo(wide.tops[1]! + wide.heights[1]! / 2);
  });
});

describe('gridWindow', () => {
  it('mounts the rows that touch what is seen and its margin', () => {
    const next = random(3);
    for (let round = 0; round < 300; round++) {
      const count = 1 + Math.floor(next() * 500);
      const columns = 1 + Math.floor(next() * 8);
      const rowHeight = 80 + Math.floor(next() * 200);
      const height = 300 + Math.floor(next() * 600);
      const margin = Math.floor(next() * 300);
      const rows = Math.ceil(count / columns);
      const top = Math.floor(next() * rows * rowHeight);

      const touching = Array.from({ length: count }, (_, i) => i).filter((i) => {
        const y = Math.floor(i / columns) * rowHeight;
        return y <= top + height + margin && y + rowHeight > top - margin;
      });
      const [first, last] = gridWindow(count, columns, rowHeight, top, height, margin);
      expect([first, last]).toEqual([touching[0], touching.at(-1)]);
    }
  });

  it('mounts nothing of nothing', () => {
    expect(gridWindow(0, 3, 100, 0, 500, 0)).toEqual([0, -1]);
  });
});

describe('dropIndex', () => {
  // Three columns of 100, rows of 150, seven tiles.
  const at = (x: number, y: number) => dropIndex(x, y, 3, 100, 150, 7);

  it('goes before the tile whose left half it is over, after the right', () => {
    expect(at(10, 10)).toBe(0);
    expect(at(60, 10)).toBe(1);
    expect(at(140, 10)).toBe(1);
    expect(at(290, 10)).toBe(3);
    expect(at(10, 160)).toBe(3);
  });

  it('stays within the order', () => {
    expect(at(-50, -50)).toBe(0);
    expect(at(290, 400)).toBe(7);
    expect(at(9999, 9999)).toBe(7);
    expect(dropIndex(5, 5, 3, 100, 150, 0)).toBe(0);
  });
});

describe('zoom', () => {
  it('steps in round numbers and stops at the ends', () => {
    expect(zoomStep(1, 1)).toBe(1.25);
    expect(zoomStep(1.25, -1)).toBe(1);
    expect(zoomStep(5, 1)).toBe(5);
    expect(zoomStep(0.5, -1)).toBe(0.5);
    expect(clampZoom(99)).toBe(5);
  });
});
