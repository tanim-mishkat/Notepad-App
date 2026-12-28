// The choices of the output sheet and of a batch, and what they mean to the engine. Pure.
import { baseName } from '../../db/kinds';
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

/** `photo.png` becomes `photo (edited).jpg`; the folder makes it unique. */
export function editedName(name: string, format: OutFormat): string {
  const stem = baseName(name).replace(EDITED, '');
  return `${stem} (edited).${format === 'jpeg' ? 'jpg' : format}`;
}

/** What the result does not keep, in a few words each. */
export function resultNotes(
  result: Result | undefined,
  output: Output | null,
  animated: boolean,
): string[] {
  const notes: string[] = [];
  const maxBytes = output?.maxBytes;
  if (result && maxBytes !== undefined && result.blob.size > maxBytes) {
    notes.push(`Cannot get under ${limitLabel(maxBytes)}.`);
  } else if (result?.scaled) {
    notes.push('Made smaller to fit.');
  }
  if (animated) notes.push('Only the first frame is kept.');
  return notes;
}
