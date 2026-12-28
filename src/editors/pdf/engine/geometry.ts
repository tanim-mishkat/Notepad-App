// Displayed-page points to PDF user space and back.
import type { Rect, Rotation, Size } from './types';

/** `[a, b, c, d, e, f]`, as PDF writes it: x' = ax + cy + e, y' = bx + dy + f. */
export type Matrix = [number, number, number, number, number, number];

export const normalizeRotation = (degrees: number) =>
  ((((Math.round(degrees / 90) * 90) % 360) + 360) % 360) as Rotation;

export const isSideways = (rotation: Rotation) => rotation === 90 || rotation === 270;

export interface PageGeometry {
  /** The visible part of the page in user space. */
  box: Rect;
  rotation: Rotation;
  /** Points per user space unit. */
  unit: number;
}

export function displayedSize({ box, rotation, unit }: PageGeometry): Size {
  const width = box.width * unit;
  const height = box.height * unit;
  return isSideways(rotation) ? { width: height, height: width } : { width, height };
}

/**
 * View space to user space. View space is the page as displayed, in points, with PDF's own
 * axes: origin bottom-left, y up. So anything drawn in it comes out upright.
 */
export function viewMatrix({ box, rotation, unit }: PageGeometry): Matrix {
  const { x, y, width, height } = box;
  const [right, top] = [x + width, y + height];
  const [a, b, c, d, e, f] = {
    0: [1, 0, 0, 1, x, y],
    90: [0, 1, -1, 0, right, y],
    180: [-1, 0, 0, -1, right, top],
    270: [0, -1, 1, 0, x, top],
  }[rotation];
  // `|| 0` turns -0 into 0.
  return [a / unit || 0, b / unit || 0, c / unit || 0, d / unit || 0, e, f];
}

export const apply = ([a, b, c, d, e, f]: Matrix, x: number, y: number): [number, number] => [
  a * x + c * y + e,
  b * x + d * y + f,
];

/** `first`, then `then`. */
export function multiply(then: Matrix, first: Matrix): Matrix {
  const [a, b, c, d] = first;
  return [
    then[0] * a + then[2] * b,
    then[1] * a + then[3] * b,
    then[0] * c + then[2] * d,
    then[1] * c + then[3] * d,
    ...apply(then, first[4], first[5]),
  ];
}

function invert([a, b, c, d, e, f]: Matrix): Matrix {
  const det = a * d - b * c;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

/** A rectangle of user space, where it is displayed. */
export function displayedRect(page: PageGeometry, rect: Rect): Rect {
  const inverse = invert(viewMatrix(page));
  const [x1, y1] = apply(inverse, rect.x, rect.y);
  const [x2, y2] = apply(inverse, rect.x + rect.width, rect.y + rect.height);
  const { height } = displayedSize(page);
  return {
    x: Math.min(x1, x2),
    y: height - Math.max(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

/**
 * The matrix that draws an image's unit square upright into `rect` (y up), undoing the EXIF
 * orientation its pixels are stored with: a PDF viewer ignores the tag.
 */
export function imageMatrix(orientation: number, { x, y, width: w, height: h }: Rect): Matrix {
  const matrices: Matrix[] = [
    [w, 0, 0, h, x, y],
    [-w, 0, 0, h, x + w, y],
    [-w, 0, 0, -h, x + w, y + h],
    [w, 0, 0, -h, x, y + h],
    [0, -h, -w, 0, x + w, y + h],
    [0, -h, w, 0, x, y + h],
    [0, h, w, 0, x, y],
    [0, h, -w, 0, x + w, y],
  ];
  return matrices[orientation - 1] ?? matrices[0];
}
