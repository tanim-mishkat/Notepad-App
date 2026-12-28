// The choices of the output sheet and of a batch, and what they mean to the engine. Pure.
import { baseName, kindFromFile } from '../../db/kinds';
import type { OutFormat, Output, Result } from './engine';

export interface OutputOptions {
  format: OutFormat;
  /** 1–100; lossy formats, when there is no limit. */
  quality: number;
  /** Bytes; `'custom'` reads `customKb`. */
  limit: number | 'custom' | null;
  customKb: string;
}

export const FORMAT_LABELS: Record<OutFormat, string> = {
  jpeg: 'JPEG',
  png: 'PNG',
  webp: 'WebP',
  avif: 'AVIF',
};

/** Limits count in thousands: a file under one is under it whichever way its reader counts. */
const KB = 1000;
const MB = 1000 * KB;
export const LIMITS = [200 * KB, 500 * KB, MB];

export const limitLabel = (bytes: number) =>
  bytes % MB === 0 ? `${bytes / MB} MB` : `${bytes / KB} KB`;

const cut = (value: number, digits: number) => Math.floor(value * 10 ** digits) / 10 ** digits;

/**
 * A size in the units the limits are in, cut and never rounded up: a file under "500 KB"
 * reads under it.
 */
export function formatSize(bytes: number): string {
  if (bytes < KB) return `${bytes} B`;
  if (bytes < MB) return `${cut(bytes / KB, bytes < 10 * KB ? 1 : 0)} KB`;
  return `${cut(bytes / MB, bytes < 100 * MB ? 1 : 0)} MB`;
}

/** A format the picture already has is kept; otherwise photos become JPEG, the rest PNG. */
export function defaultFormat(source: string, supported: OutFormat[]): OutFormat {
  if (supported.includes(source as OutFormat)) return source as OutFormat;
  return source === 'heic' || source === 'avif' ? 'jpeg' : 'png';
}

export const defaultOptions = (format: OutFormat): OutputOptions => ({
  format,
  quality: 82,
  limit: null,
  customKb: '',
});

const MAX_DIGITS = 5;
const GROUPED = /^\d{1,3}(?:[.,]\d{3})+$/;

/** The whole number in typed or pasted text: "12,000" is 12000; "99,5" and "100.5" lose the fraction. */
export function wholeNumber(text: string): string {
  const number = text.replace(/[^\d.,]/g, '');
  const mark = Math.max(number.lastIndexOf('.'), number.lastIndexOf(','));
  const whole =
    number.includes('.') && number.includes(',')
      ? number.slice(0, mark)
      : GROUPED.test(number)
        ? number
        : number.split(/[.,]/)[0]!;
  // Capped last: a browser's own limit would cut "12,000" before it was read.
  return whole.replace(/\D/g, '').slice(0, MAX_DIGITS);
}

/** The limit in bytes; `undefined` without one, `NaN` while the custom one is not a size. */
export function limitBytes({ limit, customKb }: OutputOptions): number | undefined {
  if (limit === null) return undefined;
  if (limit !== 'custom') return limit;
  const kb = Number(customKb);
  return customKb.trim() && kb > 0 ? Math.round(kb * KB) : NaN;
}

/** What to ask the engine for; nothing while the options are incomplete. */
export function toOutput(options: OutputOptions): Output | null {
  const { format, quality } = options;
  const maxBytes = limitBytes(options);
  if (maxBytes === undefined)
    return format === 'png' ? { format } : { format, quality: quality / 100 };
  // With a limit the engine picks the quality.
  return Number.isNaN(maxBytes) ? null : { format, maxBytes };
}

const EDITED = / \(edited\)(?: \d+)?$/;
const extension = (format: OutFormat) => (format === 'jpeg' ? 'jpg' : format);
/** Only a known extension is one: "Trip 1.5" is a whole name. */
const stemOf = (name: string) => (kindFromFile(name) === 'file' ? name : baseName(name));

/** `photo.png` becomes `photo (edited).jpg`; the folder makes it unique. */
export const editedName = (name: string, format: OutFormat): string =>
  `${stemOf(name).replace(EDITED, '')} (edited).${extension(format)}`;

/** The name of a picture that was only converted or compressed: its own, in the new format. */
export const convertedName = (name: string, format: OutFormat): string =>
  `${stemOf(name)}.${extension(format)}`;

export const FIRST_FRAME = 'Only the first frame is kept.';

/** How a limit came out, where it changed the picture or could not be met. */
export function limitNote(result: Result | undefined, output: Output | null): string | undefined {
  const maxBytes = output?.maxBytes;
  if (result && maxBytes !== undefined && result.blob.size > maxBytes) {
    return `Cannot get under ${limitLabel(maxBytes)}.`;
  }
  return result?.scaled ? 'Made smaller to fit.' : undefined;
}
