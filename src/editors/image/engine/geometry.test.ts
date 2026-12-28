// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { cropRect, decodeScale, MAX_AREA, orientation, outputSize, svgSize } from './geometry';
import type { Edits } from './types';

const SOURCE = { width: 400, height: 300 };

describe('outputSize', () => {
  const combinations = [undefined, { x: 10, y: 20, width: 100, height: 50 }].flatMap((crop) =>
    ([undefined, 0, 90, 180, 270] as const).flatMap((rotate) =>
      [false, true].flatMap((flipH) =>
        [false, true].flatMap((flipV) =>
          [undefined, { width: 33, height: 77 }].map((resize): Edits => ({
            crop,
            rotate,
            flipH,
            flipV,
            resize,
          })),
        ),
      ),
    ),
  );

  it.each(combinations.map((edits) => [JSON.stringify(edits), edits]))('of %s', (_, edits) => {
    const [w, h] = edits.crop ? [100, 50] : [400, 300];
    const turned = edits.rotate === 90 || edits.rotate === 270;
    const expected = edits.resize ?? (turned ? { width: h, height: w } : { width: w, height: h });
    expect(outputSize(SOURCE, edits)).toEqual(expected);
  });

  it('clamps a crop to the image, in whole pixels', () => {
    expect(cropRect(SOURCE, { x: -10, y: 290, width: 1000, height: 100 })).toEqual({
      x: 0,
      y: 290,
      width: 400,
      height: 10,
    });
    expect(cropRect(SOURCE, { x: 1.4, y: 0.6, width: 5.5, height: 4.2 })).toEqual({
      x: 1,
      y: 1,
      width: 6,
      height: 4,
    });
  });

  it('rounds a resize', () => {
    expect(outputSize(SOURCE, { resize: { width: 10.6, height: 0.6 } })).toEqual({
      width: 11,
      height: 1,
    });
  });

  it.each<[string, Edits]>([
    ['crop outside', { crop: { x: 500, y: 0, width: 10, height: 10 } }],
    ['empty crop', { crop: { x: 0, y: 0, width: 0, height: 10 } }],
    ['negative crop', { crop: { x: 50, y: 50, width: -10, height: 10 } }],
    ['crop of NaN', { crop: { x: NaN, y: 0, width: 10, height: 10 } }],
    ['endless crop', { crop: { x: 0, y: 0, width: Infinity, height: 10 } }],
    ['zero resize', { resize: { width: 0, height: 10 } }],
    ['negative resize', { resize: { width: 10, height: -1 } }],
    ['resize of NaN', { resize: { width: NaN, height: 10 } }],
    ['endless resize', { resize: { width: 10, height: Infinity } }],
  ])('rejects a %s', (_, edits) => {
    expect(() => outputSize(SOURCE, edits)).toThrow('Invalid image size');
  });

  it('rejects an empty source', () => {
    expect(() => outputSize({ width: 0, height: 10 }, {})).toThrow('Invalid image size');
  });
});

describe('orientation', () => {
  /** Where the point one right and two down of the centre ends up. */
  const move = (edits: Edits) => {
    const [a, b, c, d] = orientation(edits);
    return [a * 1 + c * 2, b * 1 + d * 2];
  };

  it('rotates clockwise, then flips', () => {
    expect(move({})).toEqual([1, 2]);
    expect(move({ rotate: 90 })).toEqual([-2, 1]);
    expect(move({ rotate: 180 })).toEqual([-1, -2]);
    expect(move({ rotate: 270 })).toEqual([2, -1]);
    expect(move({ rotate: 90, flipH: true })).toEqual([2, 1]);
    expect(move({ rotate: 90, flipV: true })).toEqual([-2, -1]);
    expect(move({ flipH: true, flipV: true })).toEqual([-1, -2]);
  });
});

describe('decodeScale', () => {
  const resize = (width: number, height: number) => ({ resize: { width, height } });

  it('decodes in full unless the result is under half', () => {
    expect(decodeScale(SOURCE, {}, false)).toBe(1);
    expect(decodeScale(SOURCE, resize(200, 150), false)).toBe(1);
    expect(decodeScale(SOURCE, resize(40, 30), false)).toBeCloseTo(0.2);
    expect(decodeScale(SOURCE, {}, false, 0.1)).toBeCloseTo(0.2);
    expect(decodeScale(SOURCE, { rotate: 90, ...resize(30, 40) }, false)).toBeCloseTo(0.2);
  });

  it('counts from the crop', () => {
    const crop = { x: 0, y: 0, width: 40, height: 30 };
    expect(decodeScale(SOURCE, { crop, ...resize(40, 30) }, false)).toBe(1);
  });

  it('draws a vector image at the size of the result', () => {
    expect(decodeScale(SOURCE, resize(1600, 1200), true)).toBe(4);
    expect(decodeScale(SOURCE, resize(40, 30), true)).toBeCloseTo(0.1);
  });

  it('never goes past the largest area', () => {
    const huge = { width: 20000, height: 20000 };
    const scale = decodeScale(huge, {}, false);
    expect(huge.width * huge.height * scale * scale).toBeCloseTo(MAX_AREA);
  });
});

describe('svgSize', () => {
  const size = (width: number, height: number) => ({ width, height });

  it.each([
    ['64', '32', null, size(64, 32)],
    ['10px', '1in', null, size(10, 96)],
    ['72pt', '2.54cm', null, size(96, 96)],
    ['64', null, '0 0 20 10', size(64, 32)],
    [null, '64', '0,0,20,10', size(128, 64)],
    [null, null, '0 0 20 10', size(1024, 512)],
    [null, null, '0 0 10 20', size(512, 1024)],
    ['100%', '100%', '0 0 24 24', size(1024, 1024)],
    ['5em', null, null, size(300, 150)],
    ['0', '-4', 'junk', size(300, 150)],
    ['0.2', '0.2', null, size(1, 1)],
  ])('of %s by %s, viewBox %s', (width, height, viewBox, expected) => {
    expect(svgSize(width, height, viewBox)).toEqual(expected);
  });
});
