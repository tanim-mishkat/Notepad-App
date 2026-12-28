// What the image screen changes, kept as the engine's `Edits`. Pure: no DOM, no state.
import { outputSize, type Edits } from './engine';

export interface Size {
  width: number;
  height: number;
}

export interface Rect extends Size {
  x: number;
  y: number;
}

/** Final pixels per pixel of the picture as it is seen, along each of its sides. */
export interface Scale {
  x: number;
  y: number;
}

export interface Step {
  /** What the engine is asked for; its `resize` is `scale` in whole pixels. */
  edits: Edits;
  /** The resize as it was asked for, so that cropping and turning do not wear it down. */
  scale?: Scale;
}

export interface EditState extends Step {
  /** The picture after EXIF orientation. */
  source: Size;
  /** Earlier steps, oldest first. */
  past: Step[];
}

export type EditAction =
  | { type: 'crop'; rect: Rect } // source pixels
  | { type: 'rotate' } // 90° clockwise, as seen
  | { type: 'flip'; axis: 'h' | 'v' } // as seen
  | { type: 'resize'; scale: Scale }
  | { type: 'undo' }
  | { type: 'reset' };

export const initialEdits = (source: Size): EditState => ({ source, edits: {}, past: [] });

/** Nothing changed: the result would be the picture itself. */
export const isUntouched = ({ edits, scale }: Step) => !scale && Object.keys(edits).length === 0;

/** Whether both ask for the same picture. The reducer keeps edits in one key order. */
export const sameEdits = (a: Edits, b: Edits) => JSON.stringify(a) === JSON.stringify(b);

const atLeastOne = (value: number) => Math.max(1, Math.round(value));
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
const sideways = ({ rotate }: Edits) => rotate === 90 || rotate === 270;
const swap = ({ width, height }: Size): Size => ({ width: height, height: width });

/** Size after crop, rotate and flip, before any resize. */
export const naturalSize = (source: Size, edits: Edits): Size =>
  outputSize(source, { ...edits, resize: undefined });

/** Only what differs from the untouched picture, in one key order, so states compare. */
function tidy(source: Size, { crop, rotate, flipH, flipV }: Edits, scale?: Scale): Step {
  const edits: Edits = {};
  if (crop) {
    const x = clamp(Math.round(crop.x), 0, source.width - 1);
    const y = clamp(Math.round(crop.y), 0, source.height - 1);
    const width = Math.max(1, Math.min(source.width, Math.round(crop.x + crop.width)) - x);
    const height = Math.max(1, Math.min(source.height, Math.round(crop.y + crop.height)) - y);
    if (width < source.width || height < source.height) edits.crop = { x, y, width, height };
  }
  if (rotate) edits.rotate = rotate;
  if (flipH) edits.flipH = true;
  if (flipV) edits.flipV = true;
  if (!scale || (scale.x === 1 && scale.y === 1)) return { edits };
  // Rounded here and nowhere else: the scale itself stays exact.
  const natural = outputSize(source, edits);
  const size = {
    width: atLeastOne(natural.width * scale.x),
    height: atLeastOne(natural.height * scale.y),
  };
  if (size.width !== natural.width || size.height !== natural.height) edits.resize = size;
  return { edits, scale: { x: scale.x, y: scale.y } };
}

function apply({ edits, scale }: Step, action: EditAction): Step {
  switch (action.type) {
    case 'rotate':
      // A turn after a flip is the other flip after the turn.
      return {
        edits: {
          ...edits,
          rotate: (((edits.rotate ?? 0) + 90) % 360) as Edits['rotate'],
          flipH: edits.flipV,
          flipV: edits.flipH,
        },
        scale: scale && { x: scale.y, y: scale.x },
      };
    case 'flip':
      return {
        edits:
          action.axis === 'h'
            ? { ...edits, flipH: !edits.flipH }
            : { ...edits, flipV: !edits.flipV },
        scale,
      };
    case 'crop':
      // A resized picture keeps its scale, so the crop cuts what is on screen.
      return { edits: { ...edits, crop: action.rect }, scale };
    case 'resize':
      return { edits, scale: action.scale };
    default:
      return { edits: {} };
  }
}

export function editReducer(state: EditState, action: EditAction): EditState {
  const { source, edits, scale, past } = state;
  if (action.type === 'undo') {
    return past.length ? { source, ...past.at(-1)!, past: past.slice(0, -1) } : state;
  }
  const step = apply({ edits, scale }, action);
  const next = tidy(source, step.edits, step.scale);
  // What changes nothing is not a step to undo.
  if (JSON.stringify(next) === JSON.stringify(tidy(source, edits, scale))) return state;
  return { source, ...next, past: [...past, scale ? { edits, scale } : { edits }] };
}

/** Size of the whole picture as it is seen: turned, not cropped or resized. */
export const viewSize = (source: Size, edits: Edits): Size =>
  sideways(edits) ? swap(source) : source;

function turn(rect: Rect, size: Size, rotate: Edits['rotate']): Rect {
  const { x, y, width, height } = rect;
  switch (rotate) {
    case 90:
      return { x: size.height - y - height, y: x, width: height, height: width };
    case 180:
      return { x: size.width - x - width, y: size.height - y - height, width, height };
    case 270:
      return { x: y, y: size.width - x - width, width: height, height: width };
    default:
      return rect;
  }
}

function mirror(rect: Rect, size: Size, { flipH, flipV }: Edits): Rect {
  return {
    ...rect,
    x: flipH ? size.width - rect.x - rect.width : rect.x,
    y: flipV ? size.height - rect.y - rect.height : rect.y,
  };
}

/** A rectangle of the source, where it is seen once turned and flipped. */
export const toView = (rect: Rect, source: Size, edits: Edits): Rect =>
  mirror(turn(rect, source, edits.rotate), viewSize(source, edits), edits);

/** The inverse of `toView`. */
export function toSource(rect: Rect, source: Size, edits: Edits): Rect {
  const view = viewSize(source, edits);
  const back = ((360 - (edits.rotate ?? 0)) % 360) as Edits['rotate'];
  return turn(mirror(rect, view, edits), view, back);
}

export type Matrix = [a: number, b: number, c: number, d: number, e: number, f: number];

/**
 * Where a source pixel lands in a `box` that shows the result, as a CSS `matrix()`: cut,
 * turned clockwise, flipped, then stretched over the box. The engine's own order, so the
 * picture on screen is the file whatever kind of source it is.
 */
export function previewMatrix(source: Size, edits: Edits, box: Size): Matrix {
  const crop = edits.crop ?? { x: 0, y: 0, ...source };
  const turned = sideways(edits) ? swap(crop) : { width: crop.width, height: crop.height };
  // The turn, about the corner of the crop, moved back into view.
  let [a, b, c, d, e, f] = (
    {
      0: [1, 0, 0, 1, 0, 0],
      90: [0, 1, -1, 0, crop.height, 0],
      180: [-1, 0, 0, -1, crop.width, crop.height],
      270: [0, -1, 1, 0, 0, crop.width],
    } as Record<number, Matrix>
  )[edits.rotate ?? 0]!;
  e -= a * crop.x + c * crop.y;
  f -= b * crop.x + d * crop.y;
  if (edits.flipH) [a, c, e] = [-a, -c, turned.width - e];
  if (edits.flipV) [b, d, f] = [-b, -d, turned.height - f];
  const x = box.width / turned.width;
  const y = box.height / turned.height;
  return [a * x, b * y, c * x, d * y, e * x, f * y];
}

/** The crop in view pixels; the whole view without one. */
export const cropInView = (source: Size, edits: Edits): Rect =>
  toView(edits.crop ?? { x: 0, y: 0, ...source }, source, edits);

/** `base` at `scale`, in whole pixels. */
export const scaledSize = (base: Size, scale: number | Scale): Size => {
  const { x, y } = typeof scale === 'number' ? { x: scale, y: scale } : scale;
  return { width: atLeastOne(base.width * x), height: atLeastOne(base.height * y) };
};

/** `size` reduced to fit a long side; never enlarged. */
export function withinSide(size: Size, maxSide: number): Size {
  const long = Math.max(size.width, size.height);
  return long <= maxSide ? size : scaledSize(size, maxSide / long);
}

/** Smallest picture drawn, so that a single pixel can still be seen and held. */
const MIN_SHOWN = 64;
const MIN_THICKNESS = 8;

/**
 * Where a picture of `size` sits in `stage`: whole, never enlarged unless it is tiny, and
 * never thinner than can be seen.
 */
export function fitBox(size: Size, stage: Size): Size & { enlarged: boolean } {
  const long = Math.max(size.width, size.height);
  const fit = Math.min(stage.width / size.width, stage.height / size.height);
  const scale = Math.max(0, Math.min(fit, Math.max(1, MIN_SHOWN / long)));
  return {
    width: Math.min(stage.width, Math.max(MIN_THICKNESS, size.width * scale)),
    height: Math.min(stage.height, Math.max(MIN_THICKNESS, size.height * scale)),
    enlarged: scale > 1,
  };
}

export type Handle = 'move' | 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se';

/**
 * The crop after `handle` moved by (dx, dy) from `start`, kept inside `bounds`, at least
 * `min` on each side and, with `ratio` (width / height), in that shape.
 */
export function dragRect(
  start: Rect,
  handle: Handle,
  dx: number,
  dy: number,
  bounds: Size,
  ratio?: number,
  min = 1,
): Rect {
  if (handle === 'move') {
    return {
      ...start,
      x: clamp(start.x + dx, 0, bounds.width - start.width),
      y: clamp(start.y + dy, 0, bounds.height - start.height),
    };
  }
  let left = start.x;
  let top = start.y;
  let right = start.x + start.width;
  let bottom = start.y + start.height;
  const west = handle.includes('w');
  const north = handle.includes('n');
  if (west) left = clamp(left + dx, 0, right - min);
  if (handle.includes('e')) right = clamp(right + dx, left + min, bounds.width);
  if (north) top = clamp(top + dy, 0, bottom - min);
  if (handle.includes('s')) bottom = clamp(bottom + dy, top + min, bounds.height);
  if (!ratio) return { x: left, y: top, width: right - left, height: bottom - top };

  let width = right - left;
  let height = bottom - top;
  const corner = handle.length === 2;
  const horizontal = handle === 'e' || handle === 'w';
  // Room from the edges that stay: an edge handle grows both ways across its own axis.
  const centreX = start.x + start.width / 2;
  const centreY = start.y + start.height / 2;
  const maxWidth =
    corner || horizontal
      ? west
        ? right
        : bounds.width - left
      : 2 * Math.min(centreX, bounds.width - centreX);
  const maxHeight =
    corner || !horizontal
      ? north
        ? bottom
        : bounds.height - top
      : 2 * Math.min(centreY, bounds.height - centreY);

  if (corner ? width / height > ratio : horizontal) height = width / ratio;
  else width = height * ratio;
  const shrink = Math.min(1, maxWidth / width, maxHeight / height);
  width *= shrink;
  height *= shrink;

  if (corner || horizontal) left = west ? right - width : left;
  else left = centreX - width / 2;
  if (corner || !horizontal) top = north ? bottom - height : top;
  else top = centreY - height / 2;
  return { x: left, y: top, width, height };
}

/** The largest rectangle of `ratio` inside `bounds`, centred where `rect` is. */
export function ratioRect(rect: Rect, ratio: number, bounds: Size): Rect {
  const width = Math.min(bounds.width, bounds.height * ratio);
  const height = width / ratio;
  return {
    x: clamp(rect.x + rect.width / 2 - width / 2, 0, bounds.width - width),
    y: clamp(rect.y + rect.height / 2 - height / 2, 0, bounds.height - height),
    width,
    height,
  };
}

/**
 * `rect` in whole pixels of exactly `ratio` where the pixels allow it: rounding each side on
 * its own can leave a square one pixel off.
 */
export function wholeRect(rect: Rect, ratio: number | undefined, bounds: Size): Rect {
  if (!ratio) return rect;
  let width = clamp(Math.round(rect.width), 1, bounds.width);
  let height = Math.max(1, Math.round(width / ratio));
  if (height > bounds.height) {
    height = bounds.height;
    width = clamp(Math.round(height * ratio), 1, bounds.width);
  }
  return {
    x: clamp(Math.round(rect.x), 0, bounds.width - width),
    y: clamp(Math.round(rect.y), 0, bounds.height - height),
    width,
    height,
  };
}
