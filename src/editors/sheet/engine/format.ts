import { dateParts as partsOf, formatNumberCode, formatTextCode, isDateCode } from './numfmt';
import { SHIFT_1904, type DateParts } from './numfmt';
import { stripPrefixes } from './refs';
import type { Cell, CellValue, Workbook } from './types';

const DAY = 86_400_000;
/** Day 0 of the 1900 system, for dates after its invented 29 February 1900. */
const EPOCH = Date.UTC(1899, 11, 30);

/** A number with the 15 digits a spreadsheet keeps, as it is edited. */
export function generalNumber(n: number): string {
  const rounded = Number(n.toPrecision(15));
  const short = Math.abs(rounded) >= 1e15 ? rounded.toExponential() : String(rounded);
  return short.includes('e') ? short.replace(/e([+-])(\d)$/, 'E$10$2').replace('e', 'E') : short;
}

const trimmed = (digits: string) => (digits.includes('.') ? digits.replace(/\.?0+$/, '') : digits);

/** A number as `General` shows it: in at most 11 characters, the sign aside. */
export function shownNumber(n: number): string {
  const whole = generalNumber(n);
  if (!whole.includes('E') && whole.replace('-', '').length <= 11) return whole;
  const size = Math.abs(n);
  if (size >= 1e-4 && size < 1e11) {
    return trimmed(n.toFixed(Math.max(10 - String(Math.trunc(size)).length, 0)));
  }
  const [mantissa, exponent] = n.toExponential(5).split('e') as [string, string];
  return `${trimmed(mantissa)}E${exponent[0]}${exponent.slice(1).padStart(2, '0')}`;
}

/** `General` inside `TEXT`: as shown, but a small number is not given an exponent to fit. */
export function textGeneral(n: number): string {
  const plain = plainNumber(Number(n.toPrecision(15)));
  return plain.replace('-', '').length <= 11 ? plain : shownNumber(n);
}

/** `n` without an exponent, every digit that reading it back needs. */
export function plainNumber(n: number): string {
  const short = String(n);
  const at = short.indexOf('e');
  if (at < 0) return short;
  const sign = n < 0 ? '-' : '';
  const digits = short.slice(sign.length, at).replace('.', '');
  const point = 1 + Number(short.slice(at + 1));
  return point <= 0
    ? `${sign}0.${'0'.repeat(-point)}${digits}`
    : `${sign}${digits}${'0'.repeat(point - digits.length)}`;
}

/** A number as a formula turns it into text: plain while that stays within 20 characters. */
export function numberText(n: number): string {
  const short = Number(n.toPrecision(15));
  const plain = plainNumber(short);
  if (plain.length - (short < 0 ? 1 : 0) <= 20) return plain;
  return short
    .toExponential()
    .replace(/e([+-])(\d)$/, 'E$10$2')
    .replace('e', 'E');
}

/** The serial number of a date; months and days out of range carry over. */
export function serialOf(year: number, month: number, day: number, date1904 = false): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  const serial = Math.round((date.getTime() - EPOCH) / DAY);
  if (date1904) return serial - SHIFT_1904;
  return serial < 61 ? serial - 1 : serial;
}

export const dateParts = (serial: number, date1904 = false): DateParts | undefined =>
  partsOf(serial, date1904);

export const isDateFormat = (format: string | undefined) => !!format && isDateCode(format);

/** Undefined for a format that cannot show the number. */
export function formatNumber(format: string, n: number, date1904 = false): string | undefined {
  if (!format || /^general$/i.test(format)) return shownNumber(n);
  return formatNumberCode(format, n, date1904, shownNumber);
}

/** The text the grid shows. */
export function display(cell: Cell | undefined, book: Workbook): string {
  if (!cell) return '';
  if (cell.error) return cell.error;
  const { value, format } = cell;
  if (value === null) return '';
  if (typeof value === 'boolean') {
    const word = value ? 'TRUE' : 'FALSE';
    return format ? formatTextCode(format, word) : word;
  }
  if (typeof value === 'number') {
    const shown = formatNumber(format ?? '', value, book.date1904);
    // A date that cannot be shown fills the cell, as in other spreadsheets.
    return shown ?? (isDateFormat(format) ? '########' : shownNumber(value));
  }
  return format ? formatTextCode(format, value) : value;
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
export function parseDate(text: string, date1904 = false): Parsed | undefined {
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

/** A text that is a number or a date only for readers in some places. */
export const LOCALE = Symbol('locale');

const AMOUNT = /^([+-] ?)?(%)?(\$)?([+-])?(\d+(?:,\d{3,})*(?:\.\d*)?|\.\d+)([eE][+-]?\d+)? ?(%)?$/;
const DATED = /^(\d{4})([-/])(\d\d?)\2(\d\d?)(?:[ T](.+))?$/;
const CLOCK = /^(\d{1,4}):(?:(\d{1,4})(?::(\d{1,4}(?:\.\d*)?))?)? ?([AaPp][Mm]?)?$/;

/** `25:00` is a day and an hour; only one of the parts may run over. */
function clockValue(text: string): number | undefined {
  const match = CLOCK.exec(text);
  if (!match) return;
  const [, hours, minutes = '0', seconds = '0', half] = match;
  let h = Number(hours);
  const [m, s] = [Number(minutes), Number(seconds)];
  if (half) {
    if (h > 12) return;
    h = (h % 12) + (half[0]!.toLowerCase() === 'p' ? 12 : 0);
  }
  if (Number(h > 23) + Number(m > 59) + Number(s >= 60) > 1) return;
  return (h * 3600 + m * 60 + s) / 86400;
}

function amountValue(text: string): number | undefined {
  const bracketed = text.startsWith('(') && text.endsWith(')');
  const match = AMOUNT.exec(bracketed ? text.slice(1, -1) : text);
  if (!match) return;
  const [, first, before, , second, digits, exponent = '', after] = match;
  if ((first && second) || (before && after) || (bracketed && (first || second))) return;
  const number = Number(`${digits!.replaceAll(',', '')}${exponent}`);
  // Too large, or too small to be told from zero.
  if (!Number.isFinite(number) || (number === 0 && /[1-9]/.test(digits!))) return;
  const negative = bracketed || (first ?? second)?.startsWith('-');
  return (negative ? -number : number) / (before || after ? 100 : 1);
}

const MONTH_WORD =
  /\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?|[ap]m)\b/gi;

/**
 * What a text stands for in a formula: a number that means the same everywhere (ISO dates
 * among them), `LOCALE` for one that depends on where the reader is, or nothing.
 */
export function textValue(text: string, date1904 = false): number | typeof LOCALE | undefined {
  const trimmed = text.replace(/^ +| +$/g, '');
  const dated = DATED.exec(trimmed);
  if (dated) {
    const [, year, , month, day, time] = dated;
    const [y, m, d] = [Number(year), Number(month), Number(day)];
    const serial = serialOf(y, m, d, date1904);
    const back = dateParts(serial, date1904);
    // 29 February 1900, which never was, is a date here.
    const leap = !date1904 && y === 1900 && m === 2 && d === 29;
    const real = leap || (back && back.y === y && back.m === m && back.d === d);
    const part = time === undefined ? 0 : clockValue(time);
    if (y < 1900 || !real || part === undefined) return;
    return (leap ? 60 : serial) + part;
  }
  const value = clockValue(trimmed) ?? amountValue(trimmed);
  if (value !== undefined) return value;
  if (!/\p{Nd}/u.test(trimmed)) return;
  const rest = trimmed.replace(MONTH_WORD, '');
  return /^[\p{Nd}\p{Sc} .,'/\-:()+%]*$/u.test(rest) ? LOCALE : undefined;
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
