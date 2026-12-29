// The choices of the output sheet and of a batch, and what they mean to the engine. Pure.
import { baseName, kindFromFile } from '../../db/kinds';
import type { OutFormat, Output, Result } from './engine';
import { withoutMark } from '../names';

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
const digitsOf = (text: string) => text.replace(/\D/g, '');

/**
 * The whole number in typed or pasted text: "12,000" is 12000; "99,5" and "100.5" lose the
 * fraction. One too long to be meant in groups is read the other way, or as the most there is.
 */
export function wholeNumber(text: string): string {
  const number = text.replace(/[^\d.,]/g, '');
  const marks = number.length - digitsOf(number).length;
  // Typing past the end adds nothing. Cut here: a browser's own limit would cut "12,000".
  if (!marks) return number.slice(0, MAX_DIGITS);
  const mark = Math.max(number.lastIndexOf('.'), number.lastIndexOf(','));
  const mixed = number.includes('.') && number.includes(',');
  const grouped = digitsOf(mixed ? number.slice(0, mark) : number);
  const fits = grouped.length <= MAX_DIGITS;
  if (mixed || (GROUPED.test(number) && (fits || marks > 1))) {
    return fits ? grouped : '9'.repeat(MAX_DIGITS);
  }
  return digitsOf(number.split(/[.,]/)[0]!).slice(0, MAX_DIGITS);
}

/** The limit in bytes; `undefined` without one, `NaN` while the custom one is not a size. */
export function limitBytes({ limit, customKb }: OutputOptions): number | undefined {
  if (limit === null) return undefined;
  if (limit !== 'custom') return limit;
  const kb = Number(wholeNumber(customKb));
  return kb > 0 ? kb * KB : NaN;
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

const extension = (format: OutFormat) => (format === 'jpeg' ? 'jpg' : format);
/** JPEG under its rarer names. */
const ALSO_IMAGE = /\.(jfif|jpe)$/i;
/** Only a known extension is one: "Trip 1.5" is a whole name. */
const stemOf = (name: string) =>
  kindFromFile(name) === 'file' && !ALSO_IMAGE.test(name) ? name : baseName(name);

/** `photo.png` becomes `photo (edited).jpg`; the folder makes it unique. */
export const editedName = (name: string, format: OutFormat): string =>
  `${withoutMark(stemOf(name), ['edited'])} (edited).${extension(format)}`;

/** The name of a picture that was only converted or compressed: its own, in the new format. */
export const convertedName = (name: string, format: OutFormat): string =>
  `${stemOf(name)}.${extension(format)}`;

export const FIRST_FRAME = 'Only the first frame is kept.';

/**
 * How a limit came out, where it could not be met. That the picture was made smaller is
 * said only where the sizes shown do not already say it.
 */
export function limitNote(
  result: Result | undefined,
  output: Output | null,
  sizeShown: boolean,
): string | undefined {
  const maxBytes = output?.maxBytes;
  if (result && maxBytes !== undefined && result.blob.size > maxBytes) {
    return `Cannot get under ${limitLabel(maxBytes)}.`;
  }
  return result?.scaled && !sizeShown ? 'Made smaller to fit.' : undefined;
}
