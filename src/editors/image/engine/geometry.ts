import { ImageError, type Edits, type Rect, type Size } from './types';

/** No canvas or decoded image is ever larger: WebKit's limit on current iOS. */
export const MAX_AREA = 8192 * 8192;
/** What every supported device can hold, iOS 17 and older included. */
export const SAFE_AREA = 4096 * 4096;

const isSideways = ({ rotate }: Edits) => rotate === 90 || rotate === 270;

const isLength = (value: number) => Number.isFinite(value) && value >= 1;

/** The crop in whole pixels, clamped to the image. The whole image without one. */
export function cropRect(source: Size, crop: Edits['crop']): Rect {
  const { width, height } = source;
  if (!isLength(width) || !isLength(height)) throw new ImageError('invalid');
  if (!crop) return { x: 0, y: 0, width, height };
  if (![crop.x, crop.y, crop.width, crop.height].every(Number.isFinite)) {
    throw new ImageError('invalid');
  }
  const x = Math.max(0, Math.round(crop.x));
  const y = Math.max(0, Math.round(crop.y));
  const right = Math.min(width, Math.round(crop.x + crop.width));
  const bottom = Math.min(height, Math.round(crop.y + crop.height));
  if (right <= x || bottom <= y) throw new ImageError('invalid');
  return { x, y, width: right - x, height: bottom - y };
}

/** Size of the result: crop, then rotate, then flip, then resize. */
export function outputSize(source: Size, edits: Edits): Size {
  const crop = cropRect(source, edits.crop);
  if (edits.resize) {
    const width = Math.round(edits.resize.width);
    const height = Math.round(edits.resize.height);
    if (!isLength(width) || !isLength(height)) throw new ImageError('invalid');
    return { width, height };
  }
  return isSideways(edits)
    ? { width: crop.height, height: crop.width }
    : { width: crop.width, height: crop.height };
}

/** `size` with its axes as they are before the rotation. */
export const unrotated = (size: Size, edits: Edits): Size =>
  isSideways(edits) ? { width: size.height, height: size.width } : size;

/** How much the cropped pixels are scaled to give the result, on the less reduced axis. */
export function neededScale(source: Size, edits: Edits): number {
  const crop = cropRect(source, edits.crop);
  const target = unrotated(outputSize(source, edits), edits);
  return Math.max(target.width / crop.width, target.height / crop.height);
}

/** The largest factor at which the whole image may be decoded. */
export const maxDecodeScale = ({ width, height }: Size) => Math.sqrt(MAX_AREA / (width * height));

const isCropped = (source: Size, crop: Size) =>
  crop.width < source.width || crop.height < source.height;

const area = ({ width, height }: Size) => width * height;

/**
 * The factor to decode at. A much smaller result needs only twice its own pixels; a vector
 * image is drawn at whatever the result needs. `shrink` is a further reduction of the result.
 */
export function decodeScale(source: Size, edits: Edits, vector: boolean, shrink = 1): number {
  const needed = neededScale(source, edits) * shrink;
  // A small picture is cropped from its own pixels: resampling first mixes in the surroundings.
  const exact = area(source) <= SAFE_AREA && isCropped(source, cropRect(source, edits.crop));
  const wanted = vector ? needed : needed < 0.5 && !exact ? needed * 2 : 1;
  return Math.min(wanted, maxDecodeScale(source));
}

export const scaleSize = ({ width, height }: Size, scale: number): Size => ({
  width: Math.max(1, Math.round(width * scale)),
  height: Math.max(1, Math.round(height * scale)),
});

/** `size` scaled, rounded down where rounding to the nearest would go over `maxArea`. */
export function sizeWithin(size: Size, scale: number, maxArea: number): Size {
  const nearest = scaleSize(size, scale);
  if (area(nearest) <= maxArea) return nearest;
  const fit = Math.min(scale, Math.sqrt(maxArea / area(size)));
  const width = Math.min(maxArea, Math.max(1, Math.floor(size.width * fit)));
  // A width held at 1 leaves less room for the height than the scale does.
  const height = Math.max(1, Math.min(Math.floor(size.height * fit), Math.floor(maxArea / width)));
  return { width, height };
}

/** What to draw from an `<img>`: the crop, no larger than the result needs or `maxArea` allows. */
export function rasterSize(
  source: Size,
  edits: Edits,
  vector: boolean,
  shrink: number,
  maxArea: number,
): Size {
  const crop = cropRect(source, edits.crop);
  const scale = decodeScale(source, edits, vector, shrink);
  // A crop is drawn at a whole multiple of its size, so its edges land between pixels and take
  // nothing from outside. A vector image at least as large as the result needs.
  const whole = vector ? Math.max(1, Math.ceil(neededScale(source, edits) * shrink)) : 1;
  const exact = isCropped(source, crop) && area(crop) * whole ** 2 <= Math.min(SAFE_AREA, maxArea);
  return sizeWithin(crop, exact ? whole : scale, maxArea);
}

/**
 * `crop` in a `copy` of the image: whole pixels, none from outside the crop. A reduced copy went
 * through a filter, so a side that cuts through the picture gives up one pixel more.
 */
export function inwardRect(crop: Rect, source: Size, copy: Size): Rect {
  const side = (start: number, length: number, full: number, max: number) => {
    const factor = max / full;
    const extra = factor < 1 ? 1 : 0;
    // The tolerance keeps a whole number that the division left a hair off.
    const first = Math.ceil(start * factor - 1e-6) + (start > 0 ? extra : 0);
    const last = Math.floor((start + length) * factor + 1e-6) - (start + length < full ? extra : 0);
    if (last > first) return [first, Math.min(max, last) - first];
    // Too thin to spare any: the one pixel at its middle.
    return [Math.min(max - 1, Math.floor((start + length / 2) * factor)), 1];
  };
  const [x, width] = side(crop.x, crop.width, source.width, copy.width);
  const [y, height] = side(crop.y, crop.height, source.height, copy.height);
  return { x, y, width, height };
}

/** The `a b c d` of the canvas transform that rotates, then flips. */
export function orientation({ rotate = 0, flipH, flipV }: Edits): [number, number, number, number] {
  const [a, b] = { 0: [1, 0], 90: [0, 1], 180: [-1, 0], 270: [0, -1] }[rotate];
  const x = flipH ? -1 : 1;
  const y = flipV ? -1 : 1;
  // `|| 0` turns -0 into 0.
  return [a * x || 0, b * y || 0, -b * x || 0, a * y || 0];
}

const UNITS: Record<string, number> = {
  '': 1,
  px: 1,
  pt: 4 / 3,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  q: 96 / 101.6,
};

/** An absolute SVG length in pixels; nothing for percentages, `em` and the like. */
function pixels(length: string | null): number | undefined {
  const match = /^\s*\+?(\d*\.?\d+(?:e[+-]?\d+)?)\s*([a-z]*)\s*$/i.exec(length ?? '');
  const value = match ? Number(match[1]) * UNITS[match[2].toLowerCase()] : NaN;
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Long side of an SVG that has only a shape. */
export const SVG_DEFAULT_SIDE = 1024;

/** Intrinsic size of an SVG from the attributes of its root. */
export function svgSize(width: string | null, height: string | null, viewBox: string | null): Size {
  const [, , boxWidth, boxHeight] = (viewBox ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const ratio = boxWidth > 0 && boxHeight > 0 ? boxWidth / boxHeight : undefined;
  let w = pixels(width);
  let h = pixels(height);
  if (w && !h) h = ratio ? w / ratio : 150;
  else if (h && !w) w = ratio ? h * ratio : 300;
  else if (!w && !h && ratio) {
    w = ratio >= 1 ? SVG_DEFAULT_SIDE : SVG_DEFAULT_SIDE * ratio;
    h = ratio >= 1 ? SVG_DEFAULT_SIDE / ratio : SVG_DEFAULT_SIDE;
  }
  // With nothing to go by, the size a browser gives it.
  return scaleSize({ width: w ?? 300, height: h ?? 150 }, 1);
}
