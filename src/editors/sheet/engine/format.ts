// SheetJS is one module, which cannot be split: the query makes a second one, tree-shaken to
// the formatter, so that editing does not load the readers and writers (160 kB gzip).
import { SSF } from 'xlsx/xlsx.mjs?format';
import { stripPrefixes } from './refs';
import type { Cell, CellValue, Workbook } from './types';

const DAY = 86_400_000;
/** Day 0 of the 1900 system, for dates after its invented 29 February 1900. */
const EPOCH = Date.UTC(1899, 11, 30);
/** Days between the 1900 and 1904 systems. */
const SHIFT_1904 = 1462;

/** A number as `General` shows it, with the 15 digits a spreadsheet keeps. */
export function generalNumber(n: number): string {
  const short = String(Number(n.toPrecision(15)));
  return short.includes('e') ? short.replace(/e([+-])(\d)$/, 'E$10$2').replace('e', 'E') : short;
}

/** The serial number of a date; months and days out of range carry over. */
export function serialOf(year: number, month: number, day: number, date1904 = false): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  const serial = Math.round((date.getTime() - EPOCH) / DAY);
  if (date1904) return serial - SHIFT_1904;
  return serial < 61 ? serial - 1 : serial;
}

export interface DateParts {
  y: number;
  m: number;
  d: number;
  H: number;
  M: number;
  S: number;
}

export function dateParts(serial: number, date1904 = false): DateParts | undefined {
  if (serial < 0) return;
  return SSF.parse_date_code(serial, { date1904 }) ?? undefined;
}

export const isDateFormat = (format: string | undefined) => !!format && !!SSF.is_date(format);

/** Undefined for a format that cannot show the number. */
export function formatNumber(format: string, n: number, date1904 = false): string | undefined {
  if (!format || /^general$/i.test(format)) return generalNumber(n);
  // Spreadsheets round 1.005 up, as written, though its binary value lies just below.
  const nudge = /[0#?]/.test(format) && !/general|@/i.test(format) && !isDateFormat(format);
  try {
    const text: string = SSF.format(format, nudge ? n * (1 + Number.EPSILON * 2) : n, {
      date1904,
    });
    return text === '' && isDateFormat(format) ? undefined : text;
  } catch {
    return;
  }
}

/** The text the grid shows. */
export function display(cell: Cell | undefined, book: Workbook): string {
  if (!cell) return '';
  if (cell.error) return cell.error;
  const { value, format } = cell;
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') {
    return formatNumber(format ?? '', value, book.date1904) ?? generalNumber(value);
  }
  if (!format?.includes('@')) return value;
  try {
    return SSF.format(format, value);
  } catch {
    return value;
  }
}

const ISO = /^(\d{4})-(\d\d)-(\d\d)(?:[ T](\d\d?):(\d\d)(?::(\d\d))?)?$/;
const TIME = /^(\d\d?):(\d\d)(?::(\d\d))?$/;
const NUMBER =
  /^([+-])?([$€£¥₹৳])?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(e[+-]?\d+)?( ?%)?$/i;

interface Parsed {
  value: number;
  format?: string;
}

/** `13:05` as a part of a day. */
function dayPart(hours: string, minutes: string, seconds = '0'): number | undefined {
  const [h, m, s] = [Number(hours), Number(minutes), Number(seconds)];
  if (h < 24 && m < 60 && s < 60) return (h * 3600 + m * 60 + s) / 86400;
}

/** ISO dates and times only: other ways of writing them depend on where the reader is. */
function parseDate(text: string, date1904: boolean): Parsed | undefined {
  const iso = ISO.exec(text);
  if (iso) {
    const [, year, month, day, hours, minutes, seconds] = iso;
    const [y, m, d] = [Number(year), Number(month), Number(day)];
    const serial = serialOf(y, m, d, date1904);
    const back = dateParts(serial, date1904);
    if (y < 1900 || !back || back.y !== y || back.m !== m || back.d !== d) return;
    if (hours === undefined) return { value: serial, format: 'yyyy-mm-dd' };
    const part = dayPart(hours, minutes!, seconds);
    if (part === undefined) return;
    return { value: serial + part, format: `yyyy-mm-dd hh:mm${seconds ? ':ss' : ''}` };
  }
  const time = TIME.exec(text);
  if (!time) return;
  const value = dayPart(time[1]!, time[2]!, time[3]);
  if (value !== undefined) return { value, format: `hh:mm${time[3] ? ':ss' : ''}` };
}

function parseAmount(text: string): (Parsed & { digits: string }) | undefined {
  const match = NUMBER.exec(text);
  if (!match) return;
  const [, sign, currency, digits, exponent = '', percent] = match;
  if (currency && percent) return;
  let value = Number(`${sign ?? ''}${digits!.replaceAll(',', '')}${exponent}`);
  if (percent) value /= 100;
  if (!Number.isFinite(value)) return;
  const decimals = /\./.test(digits!) && !digits!.endsWith('.') ? '.00' : '';
  const format = currency
    ? `"${currency}"#,##0${decimals}`
    : percent
      ? `0${decimals}%`
      : exponent
        ? '0.00E+00'
        : digits!.includes(',')
          ? `#,##0${decimals}`
          : undefined;
  return { value, format, digits: digits! };
}

/** The number a text stands for in arithmetic, if any. */
export function parseNumber(text: string): number | undefined {
  const trimmed = text.trim();
  return (parseAmount(trimmed) ?? parseDate(trimmed, false))?.value;
}

export type Input =
  { value: CellValue; format?: string; formula?: undefined } | { formula: string };

/** What a typed text means. A leading apostrophe keeps it text. */
export function parseInput(input: string, date1904 = false): Input {
  if (input === '') return { value: null };
  if (input.startsWith("'")) return { value: input.slice(1) };
  if (input.startsWith('=') && input.length > 1) return { formula: input.slice(1) };
  const text = input.trim();
  const word = text.toUpperCase();
  if (word === 'TRUE' || word === 'FALSE') return { value: word === 'TRUE' };
  const amount = parseAmount(text);
  if (amount) {
    // Codes with leading zeros and long account numbers would lose digits as numbers.
    const plain = amount.digits.replaceAll(',', '').replace('.', '');
    const lossy = /^0\d/.test(amount.digits) || plain.replace(/^0+/, '').length > 15;
    return lossy ? { value: input } : { value: amount.value, format: amount.format };
  }
  return parseDate(text, date1904) ?? { value: input };
}

const pad = (n: number) => String(n).padStart(2, '0');

function isoOf(serial: number, format: string, date1904: boolean): string | undefined {
  // To the nearest second.
  const parts = dateParts(Math.round(serial * 86400) / 86400, date1904);
  if (!parts) return;
  const { y, m, d, H, M, S } = parts;
  const time = `${pad(H)}:${pad(M)}${S ? `:${pad(S)}` : ''}`;
  if (serial < 1 && !/[yd]/i.test(format)) return time;
  const date = `${y}-${pad(m)}-${pad(d)}`;
  return H || M || S ? `${date} ${time}` : date;
}

/** What the edit box shows: typing it back gives the same cell. */
export function inputOf(cell: Cell | undefined, book?: Workbook): string {
  if (!cell) return '';
  if (cell.formula !== undefined) {
    try {
      return `=${stripPrefixes(cell.formula)}`;
    } catch {
      return `=${cell.formula}`;
    }
  }
  if (cell.error) return cell.error;
  const { value, format } = cell;
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') {
    if (isDateFormat(format)) {
      const iso = isoOf(value, format!, !!book?.date1904);
      if (iso) return iso;
    }
    return format?.includes('%') ? `${generalNumber(value * 100)}%` : generalNumber(value);
  }
  const typed = parseInput(value);
  return typed.formula === undefined && typed.value === value ? value : `'${value}`;
}
