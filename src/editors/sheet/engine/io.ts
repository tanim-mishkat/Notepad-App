import { CFB, read, write, type CellObject, type WorkBook, type WorkSheet } from 'xlsx';
import { escapeHtml } from '../../../convert/shared';
import { extOf } from '../../../db/kinds';
import { decodeText } from '../../../db/text';
import { recalc } from './calc';
import { countCells, eachCell, extent, getCell, newSheet, putCell } from './cells';
import { readDelimited, writeDelimited } from './csv';
import { renameSheet, sheetNameProblem } from './edit';
import { display, isDateFormat } from './format';
import { ODS_MIME, readOds, writeOds } from './ods';
import { writable } from './parse';
import { addPrefixes, cellName, fromFile, shiftRefs } from './refs';
import { MAX_CELLS, MAX_COLS, MAX_FILE_BYTES, MAX_ROWS, SheetError } from './types';
import type { Cell, Sheet, Workbook, WriteFormat, WriteOptions } from './types';
import { attributesOf, unescapeXml } from './xml';
import { unzip, zip, type Entries } from './zip';

// Files to workbooks and back. Heavy: runs in the worker, or is loaded only without one.

/** Cell elements in the XML of an `.xlsx`, styled empty ones included. */
const MAX_XML_CELLS = 2_000_000;
/** The rectangles the `.xlsx` and `.xls` writers walk, holes included. */
const MAX_GRID = 20_000_000;
/** Cells laid out as a table, holes included. */
const MAX_TABLE = 500_000;
const MAX_TEXT = 32_767;
/**
 * A column width in a file counts digits of the default font: 7 px in Excel's own, which the
 * files we write are made to declare too.
 */
const CHAR_PX = 7;

const MIME: Record<WriteFormat, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  ods: ODS_MIME,
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  json: 'application/json',
  html: 'text/html',
};

/** Error codes as BIFF and SheetJS number them. */
const ERRORS: Record<number, string> = {
  0: '#NULL!',
  7: '#DIV/0!',
  15: '#VALUE!',
  23: '#REF!',
  29: '#NAME?',
  36: '#NUM!',
  42: '#N/A',
  43: '#GETTING_DATA',
};
/** Ours that files do not know are written as `#REF!`. */
const errorCode = (error: string) =>
  Number(Object.keys(ERRORS).find((code) => ERRORS[Number(code)] === error) ?? 23);

const SHEETJS = {
  type: 'array',
  cellFormula: true,
  cellNF: true,
  cellStyles: true,
  cellText: false,
  cellHTML: false,
  xlfn: true,
  dense: true,
} as const;

interface SheetExtra {
  frozenRows?: number;
  frozenCols?: number;
  /** Formulas to use instead of SheetJS's, by `row,col`. */
  formulas?: Map<string, string>;
}

const tooLarge = (message?: string): never => {
  throw new SheetError('too-large', message);
};

function parseWith(bytes: Uint8Array): WorkBook {
  try {
    return read(bytes, SHEETJS);
  } catch (error) {
    if (error instanceof Error && /password|encrypt/i.test(error.message)) {
      throw new SheetError('password-protected');
    }
    throw new SheetError('unreadable');
  }
}

function toCell(source: CellObject): Cell | undefined {
  const cell: Cell = { value: null };
  if (source.t === 'e') cell.error = ERRORS[source.v as number] ?? '#VALUE!';
  else if (source.t !== 'z' && source.v !== undefined) {
    cell.value = source.v as string | number | boolean;
  }
  if (typeof source.z === 'string' && source.z !== 'General') cell.format = source.z;
  if (source.f) {
    cell.formula = fromFile(source.f.replace(/^=/, ''));
    if (source.F) {
      cell.array = source.F;
      cell.unsupported = true;
    }
  }
  // A format with nothing in it is left behind: there can be millions.
  return cell.value === null && !cell.error && cell.formula === undefined ? undefined : cell;
}

function fromSheetJs(source: WorkBook, extras: SheetExtra[]): Workbook {
  let count = 0;
  const sheets = source.SheetNames.map((name, index) => {
    const ws = source.Sheets[name] as WorkSheet;
    const extra = extras[index] ?? {};
    const sheet = newSheet(name);
    // `forEach` skips the holes, however far apart the cells lie.
    (ws['!data'] ?? []).forEach((line, row) => {
      line?.forEach((value, col) => {
        const cell = value && row < MAX_ROWS && col < MAX_COLS ? toCell(value) : undefined;
        if (!cell) return;
        const shared = extra.formulas?.get(`${row},${col}`);
        if (shared !== undefined) cell.formula = fromFile(shared);
        if (++count > MAX_CELLS) tooLarge();
        putCell(sheet, row, col, cell);
      });
    });
    for (const { s, e } of ws['!merges'] ?? []) {
      if (!(s.r >= 0 && s.c >= 0 && e.r < MAX_ROWS && e.c < MAX_COLS)) continue;
      (sheet.merges ??= []).push({ r0: s.r, c0: s.c, r1: e.r, c1: e.c });
      sheet.rows = Math.max(sheet.rows, e.r + 1);
      sheet.cols = Math.max(sheet.cols, e.c + 1);
    }
    ws['!cols']?.forEach((column, col) => {
      // SheetJS guesses the digit width for `wpx`, often wrongly.
      const px = column?.width ? column.width * CHAR_PX : column?.wpx;
      if (px && col < MAX_COLS) (sheet.colWidths ??= {})[col] = Math.round(px);
    });
    if (source.Workbook?.Sheets?.[index]?.Hidden) sheet.hidden = true;
    if (extra.frozenRows) sheet.frozenRows = extra.frozenRows;
    if (extra.frozenCols) sheet.frozenCols = extra.frozenCols;
    return sheet;
  });
  const book: Workbook = { sheets };
  if (source.Workbook?.WBProps?.date1904) book.date1904 = true;
  return book;
}

const decoder = new TextDecoder();

/** The sheet parts of an `.xlsx`, in the workbook's order. */
function sheetParts(entries: Entries): string[] {
  const text = (name: string) => {
    const bytes = entries.get(name);
    return bytes ? decoder.decode(bytes) : '';
  };
  const targets = new Map<string, string>();
  for (const [, source] of text('xl/_rels/workbook.xml.rels').matchAll(
    /<(?:\w+:)?Relationship\b([^<>]*)>/g,
  )) {
    const { Id, Target = '' } = attributesOf(source!);
    targets.set(Id!, Target.startsWith('/') ? Target.slice(1) : `xl/${Target}`);
  }
  return [...text('xl/workbook.xml').matchAll(/<(?:\w+:)?sheet\b([^<>]*)>/g)].map(([, source]) => {
    const attributes = attributesOf(source!);
    const id = Object.keys(attributes).find((key) => key.endsWith(':id'));
    return targets.get(attributes[id ?? ''] ?? '') ?? '';
  });
}

/** `AB12` as zero-based row and column. */
function position(reference: string): [row: number, col: number] {
  const [, letters = '', digits = ''] = /^([A-Z]+)(\d+)$/.exec(reference) ?? [];
  let col = 0;
  for (const letter of letters) col = col * 26 + letter.charCodeAt(0) - 64;
  return [Number(digits) - 1, col - 1];
}

/**
 * The formulas that cells share with a neighbour, worked out here: SheetJS also moves what
 * only looks like a reference, inside texts and sheet names.
 */
function sharedFormulas(xml: string): Map<string, string> | undefined {
  if (!/\bt=["']shared["']/.test(xml)) return;
  const masters = new Map<string, { formula: string; row: number; col: number }>();
  const formulas = new Map<string, string>();
  // A cell's formula is its first child.
  const cells =
    /<(?:\w+:)?c\b([^<>]*)(?<!\/)>\s*<(?:\w+:)?f\b([^<>]*?)(?:\/>|>([^<]*)<\/(?:\w+:)?f>)/g;
  for (const [, cell, attributes, text] of xml.matchAll(cells)) {
    const formula = attributesOf(attributes!);
    if (formula.t !== 'shared') continue;
    const [row, col] = position(attributesOf(cell!).r ?? '');
    if (text) masters.set(formula.si!, { formula: unescapeXml(text), row, col });
    else {
      const master = masters.get(formula.si!);
      if (!master) continue;
      const shifted = shiftRefs(master.formula, row - master.row, col - master.col);
      formulas.set(`${row},${col}`, shifted);
    }
  }
  return formulas;
}

async function readXlsx(entries: Entries): Promise<Workbook> {
  const parts = sheetParts(entries);
  const extras: SheetExtra[] = [];
  let elements = 0;
  // Patterns here stop at the next `<`, so that unclosed tags do not take quadratic time.
  for (const [name, bytes] of entries) {
    if (!/^xl\/(work|chart|macro|dialog)sheets\/[^/]*\.xml$/i.test(name)) continue;
    let xml = decoder.decode(bytes);
    for (const match of xml.matchAll(/<(?:\w+:)?c[\s/>]/g)) {
      if (match && ++elements > MAX_XML_CELLS) tooLarge();
    }
    // SheetJS makes an entry for every column a `<col>` spans.
    for (const [, last] of xml.matchAll(/<(?:\w+:)?col\b[^<>]*?\bmax=["'](\d+)/g)) {
      if (Number(last) > MAX_COLS) throw new SheetError('unreadable');
    }
    // And visits every cell a link covers, which can be the whole sheet. Links are not kept.
    if (xml.includes('hyperlink')) {
      xml = xml.replace(/<(?:\w+:)?hyperlink\b[^<>]*>/g, '');
      entries.set(name, new TextEncoder().encode(xml));
    }
    const index = parts.indexOf(name);
    if (index < 0) continue;
    const pane = /<(?:\w+:)?pane\b([^<>]*)>/.exec(xml);
    const { state, xSplit, ySplit } = pane ? attributesOf(pane[1]!) : ({} as never);
    const frozen = state?.startsWith('frozen');
    extras[index] = {
      formulas: sharedFormulas(xml),
      frozenRows: frozen ? Number(ySplit) || undefined : undefined,
      frozenCols: frozen ? Number(xSplit) || undefined : undefined,
    };
  }
  // Already unpacked, so SheetJS inflates nothing.
  return fromSheetJs(parseWith(await zip(entries, () => true)), extras);
}

/** Frozen panes of a BIFF8 workbook, which SheetJS does not read. */
function xlsPanes(stream: Uint8Array): SheetExtra[] {
  const sheets: SheetExtra[] = [];
  const view = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  let depth = 0;
  let frozen = false;
  let current: SheetExtra | undefined;
  for (let at = 0; at + 4 <= stream.length;) {
    const type = view.getUint16(at, true);
    const length = view.getUint16(at + 2, true);
    if (at + 4 + length > stream.length) break;
    if (type === 0x0809 && ++depth === 1) {
      // The first substream is the workbook's own; the sheets follow in order.
      if (length >= 4 && view.getUint16(at + 6, true) !== 0x0005) sheets.push((current = {}));
      frozen = false;
    } else if (type === 0x000a) depth--;
    else if (type === 0x023e && depth === 1 && length >= 2) {
      frozen = !!(view.getUint16(at + 4, true) & 0x0008);
    } else if (type === 0x0041 && depth === 1 && length >= 4 && frozen && current) {
      current.frozenCols = view.getUint16(at + 4, true) || undefined;
      current.frozenRows = view.getUint16(at + 6, true) || undefined;
    }
    at += 4 + length;
  }
  return sheets;
}

function readXls(bytes: Uint8Array): Workbook {
  let extras: SheetExtra[] = [];
  if (bytes[0] === 0xd0) {
    let container;
    try {
      container = CFB.read(bytes, { type: 'array' });
    } catch {
      throw new SheetError('unreadable');
    }
    // An encrypted `.xlsx` is one of these containers around the zip.
    if (CFB.find(container, '/EncryptedPackage') || CFB.find(container, '/EncryptionInfo')) {
      throw new SheetError('password-protected');
    }
    const stream = CFB.find(container, '/Workbook') ?? CFB.find(container, '/Book');
    if (!stream) throw new SheetError('unsupported');
    extras = xlsPanes(Uint8Array.from(stream.content));
  }
  return fromSheetJs(parseWith(bytes), extras);
}

async function parse(bytes: Uint8Array<ArrayBuffer>, ext: string): Promise<Workbook> {
  const starts = (...head: number[]) => head.every((byte, i) => bytes[i] === byte);
  const delimited = ext === 'csv' || ext === 'tsv' || ext === 'txt';
  const empty = { sheets: [newSheet('Sheet1')] };
  if (!bytes.length) {
    if (delimited) return empty;
    throw new SheetError('unreadable');
  }
  if (starts(0x50, 0x4b, 0x03, 0x04)) {
    const entries = await unzip(bytes);
    const mimetype = decoder.decode(entries.get('mimetype') ?? new Uint8Array());
    if (mimetype.startsWith(ODS_MIME)) return readOds(entries, MAX_CELLS);
    if (entries.has('xl/workbook.xml') || entries.has('xl/workbook.bin')) return readXlsx(entries);
    if (entries.has('content.xml')) return readOds(entries, MAX_CELLS);
    throw new SheetError('unsupported');
  }
  if (starts(0xd0, 0xcf, 0x11, 0xe0) || (bytes[0] === 0x09 && bytes[1]! <= 0x08 && !bytes[3])) {
    return readXls(bytes);
  }
  if (!delimited) {
    // Programs that export "Excel" often write a web page or XML under that name.
    const head = decodeText(bytes.slice(0, 1024).buffer).trimStart();
    if ((ext === 'xls' || ext === 'xml') && head.startsWith('<')) return readXls(bytes);
    // A workbook format that does not open like one is damaged, not text.
    if (['xlsx', 'xlsm', 'xlsb', 'ods'].includes(ext)) throw new SheetError('unreadable');
  }
  const text = decodeText(bytes.buffer);
  // Text has next to no control characters.
  // eslint-disable-next-line no-control-regex
  if ((text.slice(0, 4096).match(/[\u0001-\u0008\u000e-\u001a\u001c-\u001f]/g)?.length ?? 0) > 4) {
    throw new SheetError('unsupported');
  }
  return { sheets: [readDelimited(text, ext === 'tsv', MAX_CELLS)] };
}

export async function readBook(buffer: ArrayBuffer, name: string): Promise<Workbook> {
  if (buffer.byteLength > MAX_FILE_BYTES) tooLarge();
  const book = await parse(new Uint8Array(buffer), extOf(name));
  if (!book.sheets.length) throw new SheetError('unreadable');
  if (book.sheets.reduce((total, sheet) => total + countCells(sheet), 0) > MAX_CELLS) tooLarge();
  return recalc(book, true);
}

/** The name as a sheet may be called in a file, unlike the others in `book`. */
function cleanName(book: Workbook, name: string, index: number): string {
  const base =
    name
      .replace(/[[\]:*?/\\]/g, '_')
      .slice(0, 31)
      .replace(/^'+|'+$/g, '')
      .trim() || 'Sheet';
  let next = base;
  for (let n = 2; sheetNameProblem(book, next, index); n++) {
    next = `${base.slice(0, 31 - ` (${n})`.length)} (${n})`;
  }
  return next;
}

/** A workbook from an `.ods` or elsewhere may have names that Excel refuses. */
function withValidNames(book: Workbook): Workbook {
  return book.sheets.reduce((next, { name }, i) => {
    if (!sheetNameProblem(next, name, i)) return next;
    return renameSheet(next, i, cleanName(next, name, i));
  }, book);
}

/**
 * A link to another workbook by its number, as `.xlsx` stores them. The list of those workbooks
 * is not kept, and Excel refuses to open a file that uses a number missing from it.
 */
const NUMBERED_LINK = /(?<![\p{L}\p{N}_\]])'?\[\d+\]/u;

function toSheetJs(cell: Cell): CellObject {
  const { value, formula, format, error, array } = cell;
  if (formula !== undefined && !writable(cell)) return { t: 's', v: `=${formula}` };
  let out: CellObject;
  if (error) out = { t: 'e', v: errorCode(error) };
  else if (typeof value === 'number') out = { t: 'n', v: value };
  else if (typeof value === 'boolean') out = { t: 'b', v: value };
  else if (typeof value === 'string') {
    if (value.length > MAX_TEXT) tooLarge('A cell holds more text than Excel allows');
    out = { t: 's', v: value };
  } else out = { t: 'z' };
  if (format) out.z = format;
  // Such a formula is given up for its last result.
  if (formula !== undefined && !NUMBERED_LINK.test(formula)) out.f = addPrefixes(formula);
  if (array) out.F = array;
  return out;
}

function toWorkBook(book: Workbook, limits: { rows: number; cols: number }): WorkBook {
  let area = 0;
  const sheets = book.sheets.map((sheet) => {
    const { rows, cols } = extent(sheet);
    if (rows > limits.rows || cols > limits.cols) {
      tooLarge(`This format holds at most ${limits.rows} rows and ${limits.cols} columns`);
    }
    if ((area += rows * cols) > MAX_GRID) tooLarge('The cells are too far apart to save as Excel');
    // SheetJS expects an array for every row in range, empty ones too.
    const data: CellObject[][] = Array.from({ length: rows }, () => []);
    eachCell(sheet, (cell, row, col) => (data[row]![col] = toSheetJs(cell)));
    const ws: WorkSheet = { '!data': data };
    if (rows) ws['!ref'] = `A1:${cellName(rows - 1, cols - 1)}`;
    ws['!merges'] = sheet.merges?.map(({ r0, c0, r1, c1 }) => ({
      s: { r: r0, c: c0 },
      e: { r: r1, c: c1 },
    }));
    const widths = Object.entries(sheet.colWidths ?? {});
    if (widths.length) {
      ws['!cols'] = [];
      for (const [col, px] of widths) ws['!cols'][Number(col)] = { width: px / CHAR_PX };
    }
    return [sheet.name, ws] as const;
  });
  return {
    SheetNames: book.sheets.map((sheet) => sheet.name),
    // `fromEntries` also takes a sheet named `__proto__` as an ordinary key.
    Sheets: Object.fromEntries(sheets),
    Workbook: {
      Sheets: book.sheets.map((sheet) => ({ Hidden: sheet.hidden ? 1 : 0 })),
      WBProps: { date1904: !!book.date1904 },
    },
  };
}

/** SheetJS does not write frozen panes. */
function paneXml({ frozenRows = 0, frozenCols = 0 }: Sheet): string {
  const corner = cellName(frozenRows, frozenCols);
  const active = frozenRows && frozenCols ? 'bottomRight' : frozenRows ? 'bottomLeft' : 'topRight';
  return (
    '<sheetView workbookViewId="0"><pane' +
    (frozenCols ? ` xSplit="${frozenCols}"` : '') +
    (frozenRows ? ` ySplit="${frozenRows}"` : '') +
    ` topLeftCell="${corner}" activePane="${active}" state="frozen"/></sheetView>`
  );
}

async function writeXlsx(book: Workbook): Promise<Uint8Array<ArrayBuffer>> {
  const source = toWorkBook(book, { rows: MAX_ROWS, cols: MAX_COLS });
  const options = { bookType: 'xlsx', type: 'array', bookSST: true, compression: false } as const;
  const entries = await unzip(new Uint8Array(write(source, options) as ArrayBuffer));
  // SheetJS declares 12 pt Calibri, where Excel's default is 11.
  const styles = decoder.decode(entries.get('xl/styles.xml'));
  entries.set(
    'xl/styles.xml',
    new TextEncoder().encode(styles.replace('<sz val="12"/>', '<sz val="11"/>')),
  );
  book.sheets.forEach((sheet, i) => {
    if (!sheet.frozenRows && !sheet.frozenCols) return;
    const name = `xl/worksheets/sheet${i + 1}.xml`;
    const xml = decoder.decode(entries.get(name));
    const patched = xml.replace(/<sheetView\b[^>]*\/>/, paneXml(sheet));
    entries.set(name, new TextEncoder().encode(patched));
  });
  return zip(entries);
}

/** The record of SheetJS's only font, 12 pt Arial, up to where its name starts. */
const XLS_FONT = [0x31, 0, 0x1a, 0, 240, 0, 0, 0, 0, 0, 0x90, 1];

/** Legacy `.xls`: values only, as SheetJS writes no BIFF formulas. */
function writeXls(book: Workbook): Uint8Array<ArrayBuffer> {
  const source = toWorkBook(book, { rows: 65_536, cols: 256 });
  const options = { bookType: 'biff8', type: 'array', bookSST: true } as const;
  const bytes = new Uint8Array(write(source, options) as ArrayBuffer);
  // Arial 10, the default of these files, has digits as wide as the widths assume.
  const at = bytes.findIndex((_, i) => XLS_FONT.every((byte, k) => bytes[i + k] === byte));
  if (at >= 0) bytes[at + 4] = 200;
  return bytes;
}

/** The sheet asked for, else the first that is not hidden. */
const chosen = (book: Workbook, index: number | undefined) =>
  index ??
  Math.max(
    book.sheets.findIndex((sheet) => !sheet.hidden),
    0,
  );

function tableSize(sheet: Sheet) {
  const size = extent(sheet);
  if (size.rows * size.cols > MAX_TABLE) tooLarge('This sheet is too large for this format');
  return size;
}

/**
 * An array of rows. When the first row is all different texts, and rows follow it, each row
 * is instead an object keyed by them. Dates are written as shown; errors as their code.
 */
function writeJson(book: Workbook, index: number): string {
  const sheet = book.sheets[index]!;
  const { rows, cols } = tableSize(sheet);
  const data = Array.from({ length: rows }, (_, row) =>
    Array.from({ length: cols }, (_, col) => {
      const cell = getCell(sheet, row, col);
      if (!cell) return null;
      if (cell.error) return cell.error;
      return isDateFormat(cell.format) && typeof cell.value === 'number'
        ? display(cell, book)
        : cell.value;
    }),
  );
  const [header = [], ...rest] = data;
  const keyed =
    rest.length > 0 &&
    header.every((key) => typeof key === 'string' && key !== '') &&
    new Set(header).size === header.length;
  const out = keyed
    ? rest.map((row) =>
        Object.fromEntries(header.map((key, col) => [key as string, row[col] ?? null])),
      )
    : data;
  return `${JSON.stringify(out, null, 2)}\n`;
}

const HTML_STYLE = `
:root { color-scheme: light; }
body { margin: 0; padding: 1rem; background: #fff; color: #1a1a1a; font: 0.875rem/1.4 system-ui,
  sans-serif; }
table { border-collapse: collapse; margin-bottom: 2rem; }
td { border: 1px solid #bbb; padding: 0.2rem 0.5rem; white-space: pre-wrap; vertical-align: top;
  unicode-bidi: plaintext; }
td.n { text-align: end; }
`;

/** The visible sheets, or one, as tables. Nothing in the page can run or load. */
function writeHtml(book: Workbook, title: string, index: number | undefined): string {
  let size = 0;
  const tables = book.sheets
    .filter((sheet, i) => (index === undefined ? !sheet.hidden : i === index))
    .map((sheet) => {
      const { rows, cols } = tableSize(sheet);
      if ((size += rows * cols) > MAX_TABLE) tooLarge('Too large for a web page');
      const spans = new Map<number, string>();
      for (const { r0, c0, r1, c1 } of sheet.merges ?? []) {
        for (let row = r0; row <= Math.min(r1, rows - 1); row++) {
          for (let col = c0; col <= Math.min(c1, cols - 1); col++) {
            spans.set(row * MAX_COLS + col, '');
          }
        }
        spans.set(r0 * MAX_COLS + c0, ` colspan="${c1 - c0 + 1}" rowspan="${r1 - r0 + 1}"`);
      }
      let body = '';
      for (let row = 0; row < rows; row++) {
        let line = '';
        for (let col = 0; col < cols; col++) {
          const span = spans.get(row * MAX_COLS + col);
          if (span === '') continue;
          const cell = getCell(sheet, row, col);
          const number = typeof cell?.value === 'number' ? ' class="n"' : '';
          line += `<td${span ?? ''}${number}>${escapeHtml(display(cell, book))}</td>`;
        }
        body += `<tr>${line}</tr>\n`;
      }
      return `<h2>${escapeHtml(sheet.name)}</h2>\n<table>\n${body}</table>\n`;
    });
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${HTML_STYLE}</style>
</head>
<body>
${tables.join('')}</body>
</html>
`;
}

export async function writeBook(
  book: Workbook,
  format: WriteFormat,
  { sheet }: WriteOptions = {},
): Promise<Blob> {
  if (sheet !== undefined && !book.sheets[sheet]) throw new SheetError('invalid');
  const index = chosen(book, sheet);
  const output = async () => {
    switch (format) {
      case 'xlsx':
        return writeXlsx(withValidNames(book));
      case 'xls':
        return writeXls(withValidNames(book));
      case 'ods':
        return writeOds(withValidNames(book), MAX_CELLS);
      case 'csv':
        return writeDelimited(book, index, ',');
      case 'tsv':
        return writeDelimited(book, index, '\t');
      case 'json':
        return writeJson(book, index);
      case 'html':
        return writeHtml(book, book.sheets[index]!.name, sheet);
    }
  };
  return new Blob([await output()], { type: MIME[format] });
}
