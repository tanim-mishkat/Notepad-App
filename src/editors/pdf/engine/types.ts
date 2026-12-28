import { abortError } from '../../image/engine/types';

export type Rotation = 0 | 90 | 180 | 270;

export interface Size {
  width: number;
  height: number;
}

export interface Rect extends Size {
  x: number;
  y: number;
}

// Everything a caller sees is in displayed-page points: the page as a viewer shows it, origin
// top-left. Page numbers count from 0.

export interface PageInfo extends Size {
  rotation: Rotation;
}

export interface PdfInfo {
  pages: PageInfo[];
  encrypted: boolean;
  title?: string;
  hasForm: boolean;
  bytes: number;
}

export interface PageRef {
  source: number;
  page: number;
  /** Added to the page's own rotation, clockwise. */
  rotate?: Rotation;
}

export type PageSize = 'a4' | 'letter' | Size;

export interface ImagesToPdfOptions {
  /** 'fit': the page is the image's size, one point to a pixel, no side over 3508. */
  page: 'fit' | 'a4' | 'letter';
  margin?: number;
}

/**
 * A run of text. `x, y` is its top-left corner before rotation; it turns `angle` degrees
 * clockwise about that corner. `width` is along the baseline, `height` the font size.
 */
export interface TextItem extends Rect {
  text: string;
  angle: number;
  dir: 'ltr' | 'rtl';
  endOfLine: boolean;
}

export interface PdfDocument {
  readonly info: PdfInfo;
  /**
   * Draws the page on `target`, resizing it. A scale the device cannot hold is lowered, so
   * read the canvas size back. A later call on the same canvas ends this one.
   */
  render(
    page: number,
    target: HTMLCanvasElement | OffscreenCanvas,
    scale: number,
    signal?: AbortSignal,
  ): Promise<void>;
  text(page: number): Promise<TextItem[]>;
  destroy(): void;
}

export type CompressLevel = 'images' | 'raster';

export interface CompressOptions {
  level: CompressLevel;
  quality?: number; // 0..1, default 0.75
  maxDpi?: number; // default 150
}

/** Colours are `#rrggbb`. */
export type Mark =
  | { type: 'text'; page: number; x: number; y: number; text: string; size: number; color: string }
  | {
      type: 'ink';
      page: number;
      points: [number, number][][];
      width: number;
      color: string;
      opacity?: number;
    }
  | { type: 'highlight'; page: number; rects: Rect[]; color: string }
  | {
      type: 'shape';
      page: number;
      shape: 'rect' | 'ellipse' | 'line' | 'arrow';
      x: number;
      y: number;
      /** A line or arrow runs from x, y by this much, which may be negative. */
      width: number;
      height: number;
      stroke: string;
      strokeWidth: number;
      fill?: string;
    }
  | {
      type: 'image';
      page: number;
      x: number;
      y: number;
      width: number;
      height: number;
      image: Blob;
    };

export interface FormWidget {
  page: number;
  rect: Rect;
  /** Radio buttons: the value this button stands for. */
  option?: string;
}

export interface FormField {
  name: string;
  kind: 'text' | 'checkbox' | 'radio' | 'choice';
  value: string | boolean;
  options?: string[];
  /** Where the first widget is; a field can have several. */
  page: number;
  rect: Rect;
  widgets: FormWidget[];
  readOnly: boolean;
  multiline?: boolean;
}

const MESSAGES = {
  unreadable: 'Could not read this PDF',
  password: 'This PDF is password-protected',
  'wrong-password': 'Wrong password',
  // Encrypted, with or without a password: it can be viewed, not rewritten.
  protected: 'This PDF is protected and cannot be changed',
  'too-large': 'PDF too large for this device',
  empty: 'No pages selected',
  invalid: 'Invalid change to this PDF',
  'bad-image': 'Could not read this image',
  'no-text': 'This PDF has no text to copy',
  xfa: 'This kind of PDF form is not supported',
};

export type PdfErrorCode = keyof typeof MESSAGES;

/** The only error the engine throws, besides `AbortError`. Its message can be shown as it is. */
export class PdfError extends Error {
  readonly code: PdfErrorCode;

  constructor(code: PdfErrorCode) {
    super(MESSAGES[code]);
    this.name = 'PdfError';
    this.code = code;
  }
}

export function toPdfError(error: unknown): Error {
  if (error instanceof PdfError) return error;
  const { name, message, code } = (error ?? {}) as Error & { code?: string };
  if (name === 'AbortError') return abortError();
  if (name === 'ImageError') {
    return new PdfError(code === 'too-large' ? 'too-large' : 'bad-image');
  }
  const memory = /out of memory|allocation failed|array buffer|invalid array length/i;
  return new PdfError(memory.test(message) ? 'too-large' : 'unreadable');
}

/** Reported by Chrome and Android only; others are taken to have 4 GB. */
const memory = (globalThis.navigator as { deviceMemory?: number } | undefined)?.deviceMemory ?? 4;

/** More than this would end the tab rather than raise an error. */
export const MAX_VIEW_BYTES = memory * 128 * 2 ** 20;
/** A rewrite holds the file several times over. */
export const MAX_WRITE_BYTES = memory * 64 * 2 ** 20;

export async function readBytes(blob: Blob, max: number): Promise<Uint8Array<ArrayBuffer>> {
  if (blob.size > max) throw new PdfError('too-large');
  try {
    return new Uint8Array(await blob.arrayBuffer());
  } catch (error) {
    throw new PdfError((error as Error).name === 'RangeError' ? 'too-large' : 'unreadable');
  }
}
