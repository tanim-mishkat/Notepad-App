// Canvas work, shared by the worker and the main-thread fallback.
import { encodeWasm } from './codecs';
import { fit } from './fit';
import {
  cropRect,
  decodeScale,
  inwardRect,
  MAX_AREA,
  maxDecodeScale,
  neededScale,
  orientation,
  outputSize,
  rasterSize,
  SAFE_AREA,
  scaleSize,
  sizeWithin,
  unrotated,
} from './geometry';
import {
  ImageError,
  MIME,
  throwIfAborted,
  type Job,
  type OutFormat,
  type Result,
  type Size,
} from './types';

const DEFAULT_QUALITY = 0.82;
/** Longest side of each format that every browser can both write and read. */
const MAX_SIDE: Partial<Record<OutFormat, number>> = { jpeg: 65500, webp: 16383, avif: 32768 };

type Canvas = OffscreenCanvas | HTMLCanvasElement;
export interface Surface {
  canvas: Canvas;
  ctx: OffscreenCanvasRenderingContext2D;
}

/** Gives the memory back at once; Safari otherwise waits for the collector. */
export function release(surface: Surface | undefined) {
  if (surface) surface.canvas.width = surface.canvas.height = 0;
}

/** A canvas that is known to work: one the device cannot hold fails without an error. */
export function createSurface({ width, height }: Size): Surface {
  if (width * height > MAX_AREA) throw new ImageError('too-large');
  try {
    const canvas: Canvas =
      typeof OffscreenCanvas === 'undefined'
        ? Object.assign(document.createElement('canvas'), { width, height })
        : new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
    ctx.fillRect(width - 1, height - 1, 1, 1);
    if (!ctx.getImageData(width - 1, height - 1, 1, 1).data[3]) {
      canvas.width = canvas.height = 0;
      throw new Error('blank');
    }
    ctx.clearRect(width - 1, height - 1, 1, 1);
    ctx.imageSmoothingQuality = 'high';
    return { canvas, ctx };
  } catch {
    throw new ImageError('too-large');
  }
}

export function canAllocate(size: Size): boolean {
  try {
    release(createSurface(size));
    return true;
  } catch {
    return false;
  }
}

export function toBlob(canvas: Canvas, type: string, quality?: number): Promise<Blob> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type, quality });
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new ImageError('too-large'))),
      type,
      quality,
    );
  });
}

const native: Record<string, Promise<boolean>> = {};

/** A browser that cannot write a type silently writes PNG instead. */
export function encodesNatively(type: string): Promise<boolean> {
  native[type] ??= (async () => {
    const surface = createSurface({ width: 1, height: 1 });
    return (await toBlob(surface.canvas, type)).type === type;
  })().catch(() => false);
  return native[type];
}

async function encodeSurface(surface: Surface, format: OutFormat, quality?: number) {
  const type = MIME[format];
  try {
    if (await encodesNatively(type)) {
      const blob = await toBlob(surface.canvas, type, quality);
      if (blob.type !== type || !blob.size) throw new ImageError('too-large');
      return blob;
    }
    if (format !== 'webp' && format !== 'avif') throw new ImageError('unsupported');
    const { width, height } = surface.canvas;
    const pixels = surface.ctx.getImageData(0, 0, width, height);
    return await encodeWasm(format, pixels, quality ?? DEFAULT_QUALITY);
  } catch (error) {
    throw error instanceof ImageError ? error : new ImageError('too-large');
  }
}

/**
 * Nothing at all to see: WebKit answers a cut-off file with a clear bitmap and no error.
 * Seen on a small copy, so the check costs next to nothing.
 */
function isClear(bitmap: ImageBitmap) {
  const surface = createSurface({ width: 8, height: 8 });
  try {
    surface.ctx.drawImage(bitmap, 0, 0, 8, 8);
    return surface.ctx.getImageData(0, 0, 8, 8).data.every((value, i) => i % 4 < 3 || !value);
  } finally {
    release(surface);
  }
}

async function decode({ blob, source }: Job, scale: number): Promise<ImageBitmap> {
  const full: ImageBitmapOptions = { imageOrientation: 'from-image' };
  try {
    if (scale < 1) {
      const size = scaleSize(source, scale);
      const bitmap = await createImageBitmap(blob, {
        ...full,
        resizeWidth: size.width,
        resizeHeight: size.height,
        resizeQuality: 'high',
      });
      if (bitmap.width === size.width && bitmap.height === size.height) return bitmap;
      // Resized before it was turned, or not at all.
      bitmap.close();
    }
    return await createImageBitmap(blob, full);
  } catch {
    throw new ImageError('unreadable');
  }
}

/**
 * The cropped pixels, decoded no larger than the result needs. Scaled from their own bitmap,
 * the edges cannot pick up colour from outside the crop.
 */
async function decodeCrop(job: Job, scale: number): Promise<ImageBitmap> {
  const { source, edits } = job;
  const whole = await decode(job, scale);
  // `<img>` then says whether there really is nothing there.
  if (isClear(whole)) {
    whole.close();
    throw new ImageError('unreadable');
  }
  const crop = cropRect(source, edits.crop);
  if (crop.width === source.width && crop.height === source.height) return whole;
  const rect = inwardRect(crop, source, whole);
  let surface: Surface | undefined;
  try {
    // Copied 1:1, unless the device cannot hold that (a large crop on iOS 17 and older).
    const size =
      rect.width * rect.height <= SAFE_AREA || canAllocate(rect)
        ? rect
        : sizeWithin(rect, 1, SAFE_AREA);
    const x = size.width / rect.width;
    const y = size.height / rect.height;
    surface = createSurface(size);
    // Through a canvas: `createImageBitmap(whole, x, y, ...)` takes the wrong part of a photo
    // that EXIF turns by a quarter, in Chromium.
    surface.ctx.drawImage(whole, -rect.x * x, -rect.y * y, whole.width * x, whole.height * y);
    return await createImageBitmap(surface.canvas);
  } catch (error) {
    throw error instanceof ImageError ? error : new ImageError('too-large');
  } finally {
    release(surface);
    whole.close();
  }
}

/** Rotates, flips and resizes the cropped pixels onto a new canvas of `size`. */
function draw(cropped: ImageBitmap, { edits, output }: Job, size: Size): Surface {
  const target = unrotated(size, edits);
  let input: CanvasImageSource = cropped;
  let from: Size = cropped;
  let step: Surface | undefined;
  try {
    // One step over 2x skips pixels, so halve until within reach.
    while (from.width > 2 * target.width || from.height > 2 * target.height) {
      const next = scaleSize(
        {
          width: from.width > 2 * target.width ? from.width / 2 : from.width,
          height: from.height > 2 * target.height ? from.height / 2 : from.height,
        },
        1,
      );
      const half = createSurface(next);
      half.ctx.drawImage(input, 0, 0, next.width, next.height);
      release(step);
      step = half;
      input = half.canvas;
      from = next;
    }

    const surface = createSurface(size);
    const { ctx } = surface;
    if (output.format === 'jpeg') {
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, size.width, size.height);
    }
    ctx.setTransform(...orientation(edits), size.width / 2, size.height / 2);
    ctx.drawImage(input, -target.width / 2, -target.height / 2, target.width, target.height);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    return surface;
  } finally {
    release(step);
  }
}

/**
 * The size asked for, the largest scale of it this device and format can make, and the canvas
 * area to stay within.
 */
function resultLimit({ source, edits, output, format }: Job) {
  const full = outputSize(source, edits);
  // Only a size target allows a smaller result than asked for.
  const shrinkable = output.maxBytes !== undefined;
  const longSide = Math.max(full.width, full.height);
  const side = Math.min(1, (MAX_SIDE[output.format] ?? Infinity) / longSide);
  if (side < 1 && !shrinkable) throw new ImageError('format-limit');

  const area = full.width * full.height;
  const largest = scaleSize(full, side);
  const small = largest.width * largest.height <= SAFE_AREA;
  const maxArea = small || canAllocate(largest) ? MAX_AREA : SAFE_AREA;
  let scale = Math.min(side, Math.sqrt(maxArea / area));
  if (format !== 'svg') {
    const needed = Math.min(1, neededScale(source, edits));
    scale = Math.min(scale, maxDecodeScale(source) / needed);
  }
  if (scale < side && !shrinkable) throw new ImageError('too-large');
  return { full, scale, maxArea };
}

/** What to draw from an `<img>` for this job: which part, and at what size. */
export function rasterPlan(job: Job) {
  const { source, edits, format } = job;
  const { full, scale, maxArea } = resultLimit(job);
  const result = sizeWithin(full, scale, maxArea);
  // Up to the size of the result, which is known to fit, the device refuses no canvas.
  const room = Math.max(SAFE_AREA, result.width * result.height);
  return {
    region: cropRect(source, edits.crop),
    size: rasterSize(source, edits, format === 'svg', scale, room),
  };
}

export async function render(job: Job, signal?: AbortSignal): Promise<Result> {
  const { source, edits, output } = job;
  const { format, maxBytes } = output;
  let bitmap = job.bitmap;
  let surface: Surface | undefined;
  let drawn: number | undefined;
  try {
    throwIfAborted(signal);
    const { full, scale: limit, maxArea } = resultLimit(job);
    const quality =
      format === 'png'
        ? undefined
        : Number.isFinite(output.quality)
          ? Math.min(1, Math.max(0, output.quality!))
          : DEFAULT_QUALITY;
    bitmap ??= await decodeCrop(job, decodeScale(source, edits, false, limit));

    const sizeAt = (scale: number) => sizeWithin(full, scale, maxArea);
    const encode = async (q: number | undefined, scale: number) => {
      throwIfAborted(signal);
      if (scale !== drawn) {
        release(surface);
        surface = draw(bitmap!, job, sizeAt(scale));
        drawn = scale;
        // Nothing is drawn again, so the decoded pixels can go before the encoder needs room.
        if (maxBytes === undefined) bitmap!.close();
      }
      const blob = await encodeSurface(surface!, format, q);
      throwIfAborted(signal);
      return blob;
    };
    const longSide = Math.max(full.width, full.height);
    const best = await fit(encode, { maxBytes, quality, longSide, startScale: limit });
    const size = sizeAt(best.scale);
    return {
      blob: best.blob,
      ...size,
      quality: best.quality,
      scaled: size.width < full.width || size.height < full.height,
    };
  } finally {
    bitmap?.close();
    release(surface);
  }
}
