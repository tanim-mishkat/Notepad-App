// Main thread only: what needs an <img>. It reads a size without decoding the pixels, is the
// only way to draw an SVG, and applies EXIF orientation where `createImageBitmap` cannot.
import { decodeText } from '../../../db/text';
import { svgSize } from './geometry';
import { createSurface, release } from './render';
import { ImageError, type InFormat, type Rect, type Size } from './types';

export interface Loaded {
  size: Size;
  /** A bitmap of `region` of the image, drawn at `target` size. */
  rasterize: (region: Rect, target: Size) => Promise<ImageBitmap>;
  close: () => void;
}

/**
 * The SVG with its size written on the root, so every browser agrees on it. The parsed
 * document is inert and never joins the page: nothing in it runs or loads.
 */
async function svgSource(blob: Blob): Promise<{ url: string; size: Size }> {
  const text = decodeText(await blob.arrayBuffer());
  const { documentElement: root } = new DOMParser().parseFromString(text, 'image/svg+xml');
  if (root.localName !== 'svg') throw new ImageError('unreadable');
  const size = svgSize(
    root.getAttribute('width'),
    root.getAttribute('height'),
    root.getAttribute('viewBox'),
  );
  // Without a viewBox the drawing would not scale with the size.
  if (!root.hasAttribute('viewBox')) {
    root.setAttribute('viewBox', `0 0 ${size.width} ${size.height}`);
  }
  root.setAttribute('width', String(size.width));
  root.setAttribute('height', String(size.height));
  // A data URL, because Chrome will not export a canvas with a foreignObject from a blob URL.
  const source = new XMLSerializer().serializeToString(root);
  return { url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`, size };
}

export async function load(blob: Blob, format: InFormat): Promise<Loaded> {
  const svg = format === 'svg' ? await svgSource(blob) : undefined;
  const url = svg?.url ?? URL.createObjectURL(blob);
  const close = () => {
    if (!svg) URL.revokeObjectURL(url);
  };
  const image = new Image();
  try {
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = reject;
      image.src = url;
    });
    const size = svg?.size ?? { width: image.naturalWidth, height: image.naturalHeight };
    if (!size.width || !size.height) throw new Error('empty');
    const rasterize = async (region: Rect, target: Size) => {
      // Loaded is not decoded: drawn too soon, a damaged file comes out blank.
      await image.decode().catch(() => {
        throw new ImageError('unreadable');
      });
      const surface = createSurface(target);
      try {
        const x = target.width / region.width;
        const y = target.height / region.height;
        // The whole image, placed so that only the region lands on the canvas.
        const { width, height } = size;
        surface.ctx.drawImage(image, -region.x * x, -region.y * y, width * x, height * y);
        return await createImageBitmap(surface.canvas);
      } finally {
        release(surface);
      }
    };
    return { size, rasterize, close };
  } catch {
    close();
    // These two decode on some platforms only.
    const optional = format === 'heic' || format === 'avif';
    throw new ImageError(optional ? 'unsupported' : 'unreadable');
  }
}

let orients: Promise<boolean> | undefined;

/** Older browsers reject `from-image`. */
export function bitmapsOrient(): Promise<boolean> {
  orients ??= createImageBitmap(new ImageData(1, 1), { imageOrientation: 'from-image' }).then(
    (bitmap) => {
      bitmap.close();
      return true;
    },
    () => false,
  );
  return orients;
}
