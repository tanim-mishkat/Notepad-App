export type OutFormat = 'jpeg' | 'png' | 'webp' | 'avif';
export type InFormat = OutFormat | 'gif' | 'bmp' | 'svg' | 'heic';

export interface Size {
  width: number;
  height: number;
}

export interface Rect extends Size {
  x: number;
  y: number;
}

export interface Edits {
  crop?: { x: number; y: number; width: number; height: number }; // source pixels, after EXIF orientation
  rotate?: 0 | 90 | 180 | 270; // clockwise, applied after crop
  flipH?: boolean; // applied after rotate
  flipV?: boolean;
  resize?: { width: number; height: number }; // final size in pixels, applied last
}

export interface Output {
  format: OutFormat;
  quality?: number; // 0..1, lossy formats only, default 0.82
  maxBytes?: number; // shrink quality, then dimensions, until the file fits
}

export interface ImageInfo {
  width: number;
  height: number;
  format: string;
  animated: boolean;
}

export interface Result {
  blob: Blob;
  width: number;
  height: number;
  quality?: number;
  scaled: boolean;
}

/** What the renderer needs, on the main thread or in the worker. */
export interface Job {
  blob: Blob;
  format: InFormat;
  /** Size after EXIF orientation. */
  source: Size;
  edits: Edits;
  output: Output;
  /** The cropped part, already decoded on the main thread where the worker cannot do it. */
  bitmap?: ImageBitmap;
}

export const MIME: Record<InFormat, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  heic: 'image/heic',
};

const MESSAGES = {
  unsupported: 'Image format not supported on this device',
  unreadable: 'Could not read this image',
  'too-large': 'Image too large for this device',
  // Another format can hold it.
  'format-limit': 'Image too large for this format',
  invalid: 'Invalid image size',
};

export type ImageErrorCode = keyof typeof MESSAGES;

/** The only error the engine throws, besides `AbortError`. Its message can be shown as it is. */
export class ImageError extends Error {
  readonly code: ImageErrorCode;

  constructor(code: ImageErrorCode) {
    super(MESSAGES[code]);
    this.name = 'ImageError';
    this.code = code;
  }
}

export const abortError = () => new DOMException('The operation was aborted.', 'AbortError');

/** `signal.throwIfAborted()`, which Safari has only from 15.4. */
export function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw abortError();
}

export const toImageError = (error: unknown) =>
  error instanceof ImageError ? error : new ImageError('unreadable');
