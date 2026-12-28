// Canvas work, shared by the worker and the main-thread fallback.
import { encodeWasm } from './codecs';
import { fit } from './fit';
import {
  cropRect,
  decodeScale,
  MAX_AREA,
  maxDecodeScale,
  neededScale,
  orientation,
  outputSize,
  SAFE_AREA,
  scaleSize,
  unrotated,
} from './geometry';
import { ImageError, MIME, type Job, type OutFormat, type Result, type Size } from './types';

const DEFAULT_QUALITY = 0.82;
/** Longest side a WebP file can describe. */
const WEBP_MAX_SIDE = 16383;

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
    if (!ctx.getImageData(width - 1, height - 1, 1, 1).data[3]) throw new Error('blank');
    ctx.clearRect(width - 1, height - 1, 1, 1);
    ctx.imageSmoothingQuality = 'high';
    return { canvas, ctx };
  } catch {
    throw new ImageError('too-large');
  }
}

function canAllocate(size: Size): boolean {
  try {
    release(createSurface(size));
    return true;
  } catch {
    return false;
  }
}

function toBlob(canvas: Canvas, type: string, quality?: number): Promise<Blob> {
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

/** Crop, rotate, flip and resize onto a new canvas of `size`. */
function draw(image: ImageBitmap, { source, edits, output }: Job, size: Size): Surface {
  const crop = cropRect(source, edits.crop);
  const scaleX = image.width / source.width;
  const scaleY = image.height / source.height;
  let from = {
    x: crop.x * scaleX,
    y: crop.y * scaleY,
    width: crop.width * scaleX,
    height: crop.height * scaleY,
  };
  const target = unrotated(size, edits);
  let input: CanvasImageSource = image;
  let step: Surface | undefined;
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
    half.ctx.drawImage(
      input,
      from.x,
      from.y,
      from.width,
      from.height,
      0,
      0,
      next.width,
      next.height,
    );
    release(step);
    step = half;
    input = half.canvas;
    from = { x: 0, y: 0, ...next };
  }

  const surface = createSurface(size);
  const { ctx } = surface;
  if (output.format === 'jpeg') {
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, size.width, size.height);
  }
  ctx.setTransform(...orientation(edits), size.width / 2, size.height / 2);
  ctx.drawImage(
    input,
    from.x,
    from.y,
    from.width,
    from.height,
    -target.width / 2,
    -target.height / 2,
    target.width,
    target.height,
  );
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  release(step);
  return surface;
}

export async function render(job: Job, signal?: AbortSignal): Promise<Result> {
  const { source, edits, output } = job;
  const { format, maxBytes } = output;
  let bitmap = job.bitmap;
  let surface: Surface | undefined;
  let drawn: number | undefined;
  try {
    const full = outputSize(source, edits);
    const vector = job.format === 'svg';
    const area = full.width * full.height;
    const longSide = Math.max(full.width, full.height);

    // The largest scale of the result this device can make.
    let limit = area <= SAFE_AREA || canAllocate(full) ? 1 : Math.sqrt(SAFE_AREA / area);
    if (format === 'webp') limit = Math.min(limit, WEBP_MAX_SIDE / longSide);
    if (!vector) {
      const needed = Math.min(1, neededScale(source, edits));
      limit = Math.min(limit, maxDecodeScale(source) / needed);
    }
    // Only a size target allows a smaller result than asked for.
    if (limit < 1 && maxBytes === undefined) throw new ImageError('too-large');

    const quality =
      format === 'png'
        ? undefined
        : Number.isFinite(output.quality)
          ? Math.min(1, Math.max(0, output.quality!))
          : DEFAULT_QUALITY;
    bitmap ??= await decode(job, decodeScale(source, edits, vector, limit));

    const encode = async (q: number | undefined, scale: number) => {
      signal?.throwIfAborted();
      if (scale !== drawn) {
        release(surface);
        surface = draw(bitmap!, job, scaleSize(full, scale));
        drawn = scale;
        // Nothing is drawn again, so the decoded pixels can go before the encoder needs room.
        if (maxBytes === undefined) bitmap!.close();
      }
      const blob = await encodeSurface(surface!, format, q);
      signal?.throwIfAborted();
      return blob;
    };
    const best = await fit(encode, { maxBytes, quality, longSide, startScale: limit });
    const size = scaleSize(full, best.scale);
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
