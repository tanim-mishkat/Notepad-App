import { eachCell, newSheet, putCell } from './cells';
import { display, generalNumber } from './format';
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
  if (PLAIN_NUMBER.test(text) && text.replace(/[-.]/g, '').replace(/^0+/, '').length <= 15) {
    const value = Number(text);
    if (generalNumber(value) === text) return { value };
    // `1.50` and `0.0000001` keep their way of being written as a number format.
    const decimals = text.split('.')[1]?.length;
    if (decimals && decimals <= 20 && value.toFixed(decimals) === text) {
      return { value, format: `0.${'0'.repeat(decimals)}` };
    }
  }
  return { value: text };
}

// A spreadsheet opening a CSV runs a field that starts like a formula, so such a text gets
// an apostrophe, which `unescapeField` takes off again. Signed numbers cannot run.
const RISKY = /^'*[=+\-@\t\r\uFF1D\uFF0B\uFF0D\uFF20]/;
const SIGNED = /^'*[+-][\p{Sc}\s]*\d[\d.,\s]*([Ee][+-]?\d+)?[\s\p{Sc}%]*$/u;

const risky = (text: string) => RISKY.test(text) && !SIGNED.test(text);

export const escapeField = (text: string) => (risky(text) ? `'${text}` : text);

export const unescapeField = (text: string) =>
  text.startsWith("'") && risky(text.slice(1)) ? text.slice(1) : text;

export function readDelimited(text: string, tabbed: boolean, maxCells: number): Sheet {
  const sheet = newSheet('Sheet1');
  let cells = 0;
  const delimiter = tabbed ? '\t' : sniffDelimiter(text);
  const rows = parseDelimited(text, delimiter, MAX_ROWS + 1);
  if (rows.length > MAX_ROWS) throw new SheetError('too-large');
  rows.forEach((fields, row) => {
    if (fields.length > MAX_COLS) throw new SheetError('too-large');
    fields.forEach((field, col) => {
      if (field === '') return;
      if (++cells > maxCells) throw new SheetError('too-large');
      putCell(sheet, row, col, cellOf(unescapeField(field)));
    });
  });
  return sheet;
}

/** Fields are padded to a rectangle up to this many; a wider scatter is written ragged. */
const MAX_PADDED = 2_000_000;

/**
 * One sheet as displayed, the way spreadsheets save it: UTF-8 with a BOM, without which
 * Excel garbles everything but ASCII, and CRLF line ends.
 */
export function writeDelimited(book: Workbook, sheet: number, delimiter: ',' | '\t'): string {
  const rows: string[][] = [];
  let width = 0;
  eachCell(book.sheets[sheet]!, (cell, row, col) => {
    const shown = display(cell, book);
    if (shown === '') return;
    // Only a text can be dangerous, or a number whose format puts `=` in front.
    const text =
      typeof cell.value === 'string' || /^[=@\t\r]/.test(shown) ? escapeField(shown) : shown;
    // TSV needs quotes only where a field would otherwise be cut up or mistaken for quoted.
    const quote =
      delimiter === '\t'
        ? /^"|[\t\r\n]/.test(text)
        : /["\r\n\t,;|]/.test(text) || text !== text.trim();
    (rows[row] ??= [])[col] = quote ? `"${text.replaceAll('"', '""')}"` : text;
    if (col >= width) width = col + 1;
  });
  const padded = rows.length * width <= MAX_PADDED;
  let out = '\ufeff';
  for (let row = 0; row < rows.length; row++) {
    const fields = rows[row] ?? [];
    if (padded) fields.length = width;
    // `join` writes a hole as an empty field.
    out += `${fields.join(delimiter)}\r\n`;
  }
  return out;
}
