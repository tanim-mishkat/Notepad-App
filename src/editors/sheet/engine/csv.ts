import { eachCell, newSheet, putCell } from './cells';
import { display, formatNumber, parseDate, plainNumber } from './format';
import { MAX_COLS, MAX_ROWS, SheetError, type Cell, type Sheet, type Workbook } from './types';

// Delimited text. Nothing read from it may lose information: a field becomes a number only
// if it prints back exactly, and formulas are never made from it.

/** RFC 4180, forgiving: a quote that does not enclose its whole field is just a character. */
export function parseDelimited(
  text: string,
  delimiter: string,
  limit = Infinity,
  onQuoted?: () => void,
): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  const ends = (at: number) =>
    at >= text.length || text[at] === delimiter || text[at] === '\n' || text[at] === '\r';
  for (let at = 0; at < text.length;) {
    let field: string | undefined;
    if (text[at] === '"') {
      let value = '';
      for (let from = at + 1; ;) {
        const quote = text.indexOf('"', from);
        if (quote < 0) break;
        value += text.slice(from, quote);
        if (text[quote + 1] === '"') {
          value += '"';
          from = quote + 2;
          continue;
        }
        if (ends(quote + 1)) {
          field = value;
          at = quote + 1;
          onQuoted?.();
        }
        break;
      }
    }
    if (field === undefined) {
      let end = at;
      while (!ends(end)) end++;
      field = text.slice(at, end);
      at = end;
    }
    row.push(field);
    if (text[at] === delimiter) {
      if (++at === text.length) row.push('');
      continue;
    }
    at += text[at] === '\r' && text[at + 1] === '\n' ? 2 : 1;
    rows.push(row);
    row = [];
    if (rows.length >= limit) return rows;
  }
  if (row.length) rows.push(row);
  return rows;
}

/** The delimiter that cuts the first lines into the most even columns. */
export function sniffDelimiter(text: string): string {
  const sample = text.slice(0, 65_536);
  // Commas that only ever stand between digits are decimal commas.
  const decimalCommas = !/(^|\D),|,(\D|$)/m.test(sample);
  const order = decimalCommas ? ['\t', ';', ',', '|'] : ['\t', ',', ';', '|'];
  let best = { delimiter: ',', even: 0, quoted: 0 };
  for (const delimiter of order) {
    let quoted = 0;
    const rows = parseDelimited(sample, delimiter, 50, () => quoted++);
    // The sample may have cut its last line short.
    if (sample.length < text.length && rows.length > 1) rows.pop();
    const widths = new Map<number, number>();
    for (const row of rows) widths.set(row.length, (widths.get(row.length) ?? 0) + 1);
    const [width, count] = [...widths].sort((a, b) => b[1] - a[1])[0] ?? [1, 0];
    const even = width > 1 ? count / rows.length : 0;
    if (even > best.even || (even === best.even && even > 0 && quoted > best.quoted)) {
      best = { delimiter, even, quoted };
    }
  }
  return best.delimiter;
}

const PLAIN_NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?$/;

/** A number only if the sheet will write it back exactly as it was; otherwise the text. */
function cellOf(text: string): Cell {
  if (PLAIN_NUMBER.test(text)) {
    const value = Number(text);
    const significant = text.replace(/[-.]/g, '').replace(/^0+/, '');
    // Long whole numbers are account and card numbers more often than quantities.
    const exact = text.includes('.') || significant.replace(/0+$/, '').length <= 15;
    if (exact && plainNumber(value) === text) return { value };
    // `1.50` keeps its zeros as a number format.
    const decimals = text.split('.')[1]?.length;
    if (
      decimals &&
      decimals <= 30 &&
      significant.length <= 15 &&
      value.toFixed(decimals) === text
    ) {
      return { value, format: `0.${'0'.repeat(decimals)}` };
    }
  } else if (/^\d{4}-/.test(text)) {
    const date = parseDate(text);
    if (date && formatNumber(date.format!, date.value) === text) {
      return { value: date.value, format: date.format };
    }
  }
  return { value: text };
}

// A spreadsheet opening a CSV runs a field that starts like a formula, so such a text gets
// an apostrophe, which `unescapeField` takes off again. Signed numbers cannot run.
const RISKY = /^'*[=+\-@\t\r\uFF1D\uFF0B\uFF0D\uFF20]/;
/** Matched without the spaces, which would otherwise make it backtrack. */
const SIGNED = /^'*[+-]\p{Sc}*\d[\d.,]*([Ee][+-]?\d+)?[\p{Sc}%]*$/u;

const risky = (text: string) => RISKY.test(text) && !SIGNED.test(text.replace(/\s+/g, ''));

export const escapeField = (text: string) => (risky(text) ? `'${text}` : text);

export const unescapeField = (text: string) =>
  text.startsWith("'") && risky(text.slice(1)) ? text.slice(1) : text;

/** A first line such as `sep=;` names the delimiter and is not data. */
const DIRECTIVE = /^sep=([^\r\n"])(\r\n|\r|\n|$)/i;

export function readDelimited(text: string, tabbed: boolean, maxCells: number): Sheet {
  const sheet = newSheet('Sheet1');
  let cells = 0;
  let width = 0;
  const directive = DIRECTIVE.exec(text.slice(0, 16));
  const body = directive ? text.slice(directive[0].length) : text;
  const delimiter = directive?.[1] ?? (tabbed ? '\t' : sniffDelimiter(body));
  const rows = parseDelimited(body, delimiter, MAX_ROWS + 1);
  if (rows.length > MAX_ROWS) throw new SheetError('too-large');
  rows.forEach((fields, row) => {
    if (fields.length > MAX_COLS) throw new SheetError('too-large');
    width = Math.max(width, fields.length);
    fields.forEach((field, col) => {
      if (field === '') return;
      if (++cells > maxCells) throw new SheetError('too-large');
      putCell(sheet, row, col, cellOf(unescapeField(field)));
    });
  });
  // Blank lines and columns at the end are part of the file.
  if (rows.length > sheet.rows || width > sheet.cols) {
    sheet.padded = { rows: rows.length, cols: width };
  }
  return sheet;
}

/** Fields are padded to a rectangle up to this many; a wider scatter is written ragged. */
const MAX_PADDED = 2_000_000;

/**
 * One sheet as displayed, the way spreadsheets save it: UTF-8 with a BOM, without which
 * Excel garbles everything but ASCII, and CRLF line ends.
 */
export function writeDelimited(book: Workbook, sheet: number, delimiter: ',' | '\t'): string {
  const source = book.sheets[sheet]!;
  const { padded } = source;
  const rows: string[][] = [];
  let width = padded?.cols ?? 0;
  eachCell(source, (cell, row, col) => {
    const { value, format, error } = cell;
    // Every digit of a number that no format rounds, so that it reads back the same.
    const exact = !error && typeof value === 'number' && (!format || /^general$/i.test(format));
    const shown = exact ? plainNumber(value) : display(cell, book);
    if (shown === '') return;
    // A format can make a number look like a formula too.
    const text = escapeField(shown);
    // TSV needs quotes only where a field would otherwise be cut up or mistaken for quoted.
    const quote =
      (row === 0 && col === 0 && /^sep=./i.test(text)) ||
      (delimiter === '\t'
        ? /^"|[\t\r\n]/.test(text)
        : /["\r\n\t,;|]/.test(text) || text !== text.trim());
    (rows[row] ??= [])[col] = quote ? `"${text.replaceAll('"', '""')}"` : text;
    if (col >= width) width = col + 1;
  });
  const height = Math.max(rows.length, padded?.rows ?? 0);
  const even = height * width <= MAX_PADDED;
  let out = '\ufeff';
  for (let row = 0; row < height; row++) {
    const fields = rows[row] ?? [];
    if (even) fields.length = width;
    // `join` writes a hole as an empty field.
    out += `${fields.join(delimiter)}\r\n`;
  }
  return out;
}
