import { describe, expect, it } from 'vitest';
import {
  apply,
  displayedRect,
  displayedSize,
  imageMatrix,
  multiply,
  normalizeRotation,
  viewMatrix,
  type PageGeometry,
} from './geometry';
import type { Rotation } from './types';

/** A page whose visible box does not start at the origin. */
const page = (rotation: Rotation, unit = 1): PageGeometry => ({
  box: { x: 20, y: 30, width: 200, height: 300 },
  rotation,
  unit,
});

describe('geometry', () => {
  it('normalizes a rotation', () => {
    expect([-90, 0, 360, 450, -270].map(normalizeRotation)).toEqual([270, 0, 0, 90, 90]);
  });

  it('turns the displayed size', () => {
    expect(displayedSize(page(0))).toEqual({ width: 200, height: 300 });
    expect(displayedSize(page(90, 2))).toEqual({ width: 600, height: 400 });
  });

  it.each([
    // Where the user space point of the displayed top-left corner is.
    [0, [20, 330]],
    [90, [20, 30]],
    [180, [220, 30]],
    [270, [220, 330]],
  ] as const)('maps the displayed corner at %s degrees', (rotation, corner) => {
    const { height } = displayedSize(page(rotation));
    expect(apply(viewMatrix(page(rotation)), 0, height)).toEqual(corner);
  });

  it.each([0, 90, 180, 270] as const)('finds a rectangle again at %s degrees', (rotation) => {
    const geometry = page(rotation, 2);
    const shown = { x: 15, y: 25, width: 60, height: 40 };
    const { height } = displayedSize(geometry);
    const matrix = viewMatrix(geometry);
    const [x1, y1] = apply(matrix, shown.x, height - shown.y);
    const [x2, y2] = apply(matrix, shown.x + shown.width, height - shown.y - shown.height);
    const user = {
      x: Math.min(x1, x2),
      y: Math.min(y1, y2),
      width: Math.abs(x2 - x1),
      height: Math.abs(y2 - y1),
    };
    expect(displayedRect(geometry, user)).toEqual(shown);
  });

  it('composes matrices in order', () => {
    const move = [1, 0, 0, 1, 10, 0] as const;
    const double = [2, 0, 0, 2, 0, 0] as const;
    expect(apply(multiply([...double], [...move]), 1, 1)).toEqual([22, 2]);
  });

  // The stored pixel that must show at the top left of the upright picture, and at the top
  // right, in unit coordinates from the stored top left.
  it.each([
    [1, [0, 0], [1, 0]],
    [2, [1, 0], [0, 0]],
    [3, [1, 1], [0, 1]],
    [4, [0, 1], [1, 1]],
    [5, [0, 0], [0, 1]],
    [6, [0, 1], [0, 0]],
    [7, [1, 1], [1, 0]],
    [8, [1, 0], [1, 1]],
  ])('undoes EXIF orientation %s', (orientation, topLeft, topRight) => {
    const matrix = imageMatrix(orientation, { x: 5, y: 7, width: 40, height: 20 });
    // The image's own space runs up from its bottom row.
    const at = ([s, t]: number[]) => apply(matrix, s, 1 - t);
    expect(at(topLeft)).toEqual([5, 27]);
    expect(at(topRight)).toEqual([45, 27]);
  });
});
