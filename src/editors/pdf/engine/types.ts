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
  /** Why every change to this file is refused. `damaged` shows only at the first one. */
  readOnly?: ReadOnlyReason;
}

export type ReadOnlyReason = 'protected' | 'too-large';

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
 * A run of text; those of a line come in reading order, right to left included. `x, y` is its top-left corner before rotation; it turns `angle` degrees
 * clockwise about that corner. `width` is along the baseline, `height` the font size.
 */
export interface TextItem extends Rect {
  text: string;
  angle: number;
  dir: 'ltr' | 'rtl';
  endOfLine: boolean;
}

export interface PdfLink {
  /** In the same space as `TextItem`. */
  rect: Rect;
  /** An address as the file gives it, not checked for what is safe to open. */
  url?: string;
  /** Counted from 0. */
  page?: number;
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
  /** The links that lead to an address or to another page. Nothing is opened. */
  links(page: number): Promise<PdfLink[]>;
  /** The page as a picture, at `dpi` or as near as the device allows. Queued with the jobs. */
  image(
    page: number,
    options: { format: 'jpeg' | 'png'; dpi: number },
    signal?: AbortSignal,
  ): Promise<Blob>;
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
  /** What the file calls the field for a reader, where it says: its tooltip. */
  label?: string;
  kind: 'text' | 'checkbox' | 'radio' | 'choice';
  /** A choice's export value; a list of them where `multiple`. */
  value: string | boolean | string[];
  /** `value` is what is stored, `label` what a viewer shows. */
  options?: { value: string; label: string }[];
  /** Where the first widget is; a field can have several. */
  page: number;
  rect: Rect;
  widgets: FormWidget[];
  readOnly: boolean;
  /** Not shown by any widget. */
  hidden?: boolean;
  multiline?: boolean;
  multiple?: boolean;
  maxLength?: number;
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
  // The viewer opens it, but rewriting it could lose parts of it.
  damaged: "This PDF is damaged and can't be edited",
};

export type PdfErrorCode = keyof typeof MESSAGES;

/** The only error the engine throws, besides `AbortError`. Its message can be shown as it is. */
export class PdfError extends Error {
  readonly code: PdfErrorCode;

  constructor(code: PdfErrorCode, message = MESSAGES[code]) {
    super(message);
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
/** A rewrite holds the file several times over: a 93 MB one took up to 450 MB. */
export const MAX_WRITE_BYTES = (memory <= 2 ? 50 : 100) * 2 ** 20;

/** The one test behind `PdfInfo.readOnly` and the refusals of the writes themselves. */
export function readOnlyReason(bytes: number, encrypted: boolean): ReadOnlyReason | undefined {
  if (bytes > MAX_WRITE_BYTES) return 'too-large';
  if (encrypted) return 'protected';
}

export async function readBytes(blob: Blob, max: number): Promise<Uint8Array<ArrayBuffer>> {
  if (blob.size > max) throw new PdfError('too-large');
  try {
    return new Uint8Array(await blob.arrayBuffer());
  } catch (error) {
    throw new PdfError((error as Error).name === 'RangeError' ? 'too-large' : 'unreadable');
  }
}
