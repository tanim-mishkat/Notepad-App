// The choices of the PDF tools and what they mean to the engine. Pure.
import { baseName } from '../../db/kinds';
import { withoutMark } from '../names';
import type { CompressOptions, PageSize, Size } from './engine';

export type Level = 'light' | 'strong';

export const COMPRESS: Record<Level, CompressOptions> = {
  light: { level: 'images', quality: 0.7, maxDpi: 150 },
  strong: { level: 'raster', quality: 0.7, maxDpi: 130 },
};

/** What each level costs, in a few words. */
export const LEVEL_NOTES: Record<Level, string> = {
  light: 'Photos are compressed. Text stays text.',
  strong: 'Pages become pictures: no text to select or search, no links or forms.',
};

export const otherLevel = (level: Level): Level => (level === 'light' ? 'strong' : 'light');

const POINTS = { mm: 72 / 25.4, in: 72 };
export type Unit = keyof typeof POINTS;

/** Inches where paper is measured in them. */
export const defaultUnit = (locale: string): Unit =>
  /[-_](US|CA|LR|MM)\b/i.test(locale) ? 'in' : 'mm';

export const PAPER = {
  a4: { width: 595.28, height: 841.89 },
  letter: { width: 612, height: 792 },
};
export type Paper = keyof typeof PAPER | 'custom';

/** The longest page a PDF reader is sure to open: 200 inches. */
const MAX_POINTS = 14400;
const MIN_POINTS = 18;

/** What is kept of a typed measure: digits and one decimal mark, to two places. */
export function decimalNumber(text: string): string {
  const [whole = '', ...rest] = text.replace(/[^\d.,]/g, '').split(/[.,]/);
  const digits = whole.slice(0, 5);
  return rest.length ? `${digits}.${rest.join('').slice(0, 2)}` : digits;
}

/** A typed size in points; `null` while it is not one a page can have. */
export function customSize(width: string, height: string, unit: Unit): Size | null {
  const [w, h] = [width, height].map((text) => Number(text.replace(',', '.')) * POINTS[unit]);
  const fits = (points: number) => points >= MIN_POINTS && points <= MAX_POINTS;
  return fits(w!) && fits(h!) ? { width: w!, height: h! } : null;
}

/** What to ask the engine for; nothing while a custom size is incomplete. */
export const toPageSize = (paper: Paper, custom: Size | null): PageSize | null =>
  paper === 'custom' ? custom : paper;

const trim = (value: number, digits: number) => String(+value.toFixed(digits));

/** A size in points as it is said in `unit`: "210 × 297 mm". */
export function sizeLabel({ width, height }: Size, unit: Unit): string {
  const digits = unit === 'mm' ? 0 : 2;
  return `${trim(width / POINTS[unit], digits)} × ${trim(height / POINTS[unit], digits)} ${unit}`;
}

/** Points as a number to type, in `unit`. */
export const inUnit = (points: number, unit: Unit) =>
  trim(points / POINTS[unit], unit === 'mm' ? 0 : 2);

/** Space around a picture on its page, in points. */
export const MARGINS = { none: 0, small: 18, large: 36 };
export type Margin = keyof typeof MARGINS;

/** How fine a page's picture is, in dots an inch, by what it is called. */
export const DPI = { Small: 72, Medium: 150, Large: 300 };

/** The pixels a page comes to at `dpi`. */
export const pixelSize = ({ width, height }: Size, dpi: number): Size => ({
  width: Math.max(1, Math.round((width * dpi) / 72)),
  height: Math.max(1, Math.round((height * dpi) / 72)),
});

/** Only `.pdf` is taken off: "Report v1.2" is a whole name. */
const stemOf = (name: string) => (/\.pdf$/i.test(name) ? baseName(name) : name);
const MARKS = ['edited', 'compressed', 'resized', 'merged', 'marked', 'filled'];
const marked = (name: string, mark: string) => `${withoutMark(stemOf(name), MARKS)} (${mark}).pdf`;

export const editedName = (name: string) => marked(name, 'edited');
export const compressedName = (name: string) => marked(name, 'compressed');
export const resizedName = (name: string) => marked(name, 'resized');

export const mergedName = (name: string) => marked(name, 'merged');
export const markedName = (name: string) => marked(name, 'marked');
export const filledName = (name: string) => marked(name, 'filled');

/** Pages are counted from 1 in names, as on screen. */
const pagesMark = (first: number, last: number) =>
  first === last ? `p${first + 1}` : `p${first + 1}-${last + 1}`;

/** `Report p3-7.pdf`: the stretch of pages a part holds. */
export const partName = (name: string, first: number, last: number) =>
  `${stemOf(name)} ${pagesMark(first, last)}.pdf`;

/** Pages taken out as one file: named for their stretch when they are one, as a pick when not. */
export function extractName(name: string, positions: number[]): string {
  const [first, last] = [Math.min(...positions), Math.max(...positions)];
  return last - first + 1 === positions.length
    ? partName(name, first, last)
    : `${stemOf(name)} (pages).pdf`;
}

/** `Report p3.jpg`. */
export const pageImageName = (name: string, page: number, format: 'jpeg' | 'png') =>
  `${stemOf(name)} ${pagesMark(page, page)}.${format === 'jpeg' ? 'jpg' : 'png'}`;

/** The PDF made of pictures is named for the first of them. */
export const fromImagesName = (firstImage: string) => `${baseName(firstImage)}.pdf`;

/** Why a file is for viewing only, as the bar says it. */
export const VIEW_ONLY: Record<string, string> = {
  protected: 'Protected. View only.',
  damaged: 'Damaged. View only.',
  'too-large': 'Too large to change. View only.',
};

/** The same, of a file whose page changes went with the write that was turned down. */
export const DISCARDED: Record<string, string> = {
  protected: 'Protected. Changes discarded.',
  damaged: 'Damaged. Changes discarded.',
  'too-large': 'Too large to change. Changes discarded.',
};

/** A refused write that is true of the file, whatever is asked of it next. */
export function refusal(error: unknown): string | undefined {
  const code = (error as { code?: string } | null)?.code;
  return code === 'protected' || code === 'damaged' ? code : undefined;
}
