import { CFB, read, SSF, write, type CellObject, type WorkBook, type WorkSheet } from 'xlsx';
import { escapeHtml } from '../../../convert/shared';
import { extOf } from '../../../db/kinds';
import { decodeText, isBinary } from '../../../db/text';
import { recalc, type Cached } from './calc';
import { countCells, eachCell, extent, getCell, newSheet, putCell, validMerges } from './cells';
import { readDelimited, writeDelimited } from './csv';
import { renameSheet, sheetNameProblem } from './edit';
import { display, isDateFormat } from './format';
import { UNKNOWN } from './functions';
import { ODS_MIME, readOds, writeOds } from './ods';
import { validFormat } from './numfmt';
import { cellName, quoteSheet, rewrite, shiftRefs } from './refs';
import { MAX_CELLS, MAX_COLS, MAX_FILE_BYTES, MAX_ROWS, SheetError } from './types';
import type { Cell, Sheet, Workbook, WriteFormat, WriteOptions } from './types';
import { addPrefixes, fromFile, savedAs } from './xlsxFormula';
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
/** SheetJS never finishes writing a longer record of an `.xls`. */
const MAX_XLS_TEXT = 4_100;
const MAX_XLS_MERGES = 1_027;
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

/** Excel's built-in date formats that SheetJS takes for two-digit years or a lost colon. */
const DATE_FORMATS = { 14: 'm/d/yyyy', 22: 'm/d/yyyy h:mm', 47: 'mm:ss.0' };

const BUILTIN_FORMATS = (() => {
  const table = SSF.get_table() as Record<number, string>;
  return { ...table, ...DATE_FORMATS };
})();

/** SheetJS keeps one table of number formats: unreset, one file's go into the next. */
function resetFormats() {
  const table = SSF.get_table() as Record<number, string>;
  for (const id of Object.keys(table)) delete table[Number(id)];
  Object.assign(table, BUILTIN_FORMATS);
}

function parseWith(bytes: Uint8Array): WorkBook {
  resetFormats();
  try {
    return read(bytes, SHEETJS);
  } catch (error) {
    if (error instanceof Error && /password|encrypt/i.test(error.message)) {
      throw new SheetError('password-protected');
    }
    throw new SheetError('unreadable');
  }
}

/** What the binary formats' formulas need: whole columns and rows, and no needless quotes. */
function tidied(formula: string): string {
  if (!/'|65536|\$IV\$/.test(formula)) return formula;
  return rewrite(formula, (ref) => {
    const { a, b, sheet, sheet2, external, prefix } = ref;
    let next = ref;
    if (
      prefix.startsWith("'") &&
      !external &&
      sheet2 === undefined &&
      quoteSheet(sheet!) === sheet
    ) {
      next = { ...next, prefix: `${sheet}!` };
    }
    if (b && a.row === 0 && b.row === 65_535 && a.rowAbs && b.rowAbs && a.col !== undefined) {
      next = {
        ...next,
        a: { col: a.col, colAbs: a.colAbs },
        b: { col: b.col, colAbs: b.colAbs },
      };
    } else if (b && a.col === 0 && b.col === 255 && a.colAbs && b.colAbs && a.row !== undefined) {
      next = {
        ...next,
        a: { row: a.row, rowAbs: a.rowAbs },
        b: { row: b.row, rowAbs: b.rowAbs },
      };
    }
    return next === ref ? undefined : next;
  });
}

type Source = 'xlsx' | 'xlsb' | 'xls';

function toCell(source: CellObject, from: Source): Cell | undefined {
  const cell: Cell = { value: null };
  if (source.t === 'e') cell.error = ERRORS[source.v as number] ?? '#VALUE!';
  else if (source.t !== 'z' && source.v !== undefined) {
    cell.value = source.v as string | number | boolean;
  }
  let format = typeof source.z === 'string' ? source.z : 'General';
  // `.xlsb` gives only SheetJS's own reading of the built-in formats.
  if (from === 'xlsb') format = format.replace(/^m\/d\/yy($| h:mm$)/, 'm/d/yyyy$1');
  if (format === 'mmss.0') format = DATE_FORMATS[47];
  // Excel refuses a file that holds a format it cannot read.
  if (format !== 'General' && validFormat(format)) cell.format = format;
  if (source.f) {
    const formula = source.f.replace(/^=/, '');
    cell.formula = fromFile(from === 'xlsx' ? formula : tidied(formula));
    // How SheetJS renders what it could not resolve.
    if (formula.includes('SH33TJS')) cell.unsupported = true;
    if (source.F) {
      cell.array = source.F;
      cell.unsupported = true;
    }
  }
  // A format with nothing in it is left behind: there can be millions.
  return cell.value === null && !cell.error && cell.formula === undefined ? undefined : cell;
}

function fromSheetJs(source: WorkBook, extras: SheetExtra[], from: Source): Workbook {
  let count = 0;
  const sheets = source.SheetNames.map((name, index) => {
    const ws = source.Sheets[name] as WorkSheet;
    const extra = extras[index] ?? {};
    const sheet = newSheet(name);
    // By key: `forEach` visits every index of a sparse array, however far apart the cells.
    const data = ws['!data'] ?? [];
    for (const key of Object.keys(data)) {
      const row = Number(key);
      const line = data[row];
      if (!line || row >= MAX_ROWS) continue;
      for (const inner of Object.keys(line)) {
        const col = Number(inner);
        const value = line[col];
        const cell = value && col < MAX_COLS ? toCell(value, from) : undefined;
        if (!cell) continue;
        const shared = extra.formulas?.get(`${row},${col}`);
        if (shared !== undefined) cell.formula = fromFile(shared);
        if (++count > MAX_CELLS) tooLarge();
        putCell(sheet, row, col, cell);
      }
    }
    const merges = validMerges(
      (ws['!merges'] ?? []).flatMap(({ s, e }) =>
        s.r >= 0 && s.c >= 0 && e.r < MAX_ROWS && e.c < MAX_COLS
          ? [{ r0: s.r, c0: s.c, r1: e.r, c1: e.c }]
          : [],
      ),
    );
    if (merges.length) sheet.merges = merges;
    for (const { r1, c1 } of merges) {
      sheet.rows = Math.max(sheet.rows, r1 + 1);
      sheet.cols = Math.max(sheet.cols, c1 + 1);
    }
    ws['!cols']?.forEach((column, col) => {
      if (col >= MAX_COLS) return;
      // SheetJS guesses the digit width for `wpx`, often wrongly.
      const px = column?.width ? column.width * CHAR_PX : column?.wpx;
      if (px) (sheet.colWidths ??= {})[col] = Math.round(px);
      if (column?.hidden) (sheet.hiddenCols ??= []).push(col);
    });
    const rows = ws['!rows'] ?? [];
    for (const key of Object.keys(rows)) {
      const row = Number(key);
      const { hpt, hidden } = rows[row] ?? {};
      if (row >= MAX_ROWS) continue;
      // SheetJS takes points for pixels. 15 points is the height of an ordinary row.
      if (hpt && hpt !== 15) (sheet.rowHeights ??= {})[row] = Math.round((hpt * 4) / 3);
      if (hidden) (sheet.hiddenRows ??= []).push(row);
    }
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

/** Records of an `.xlsb` part without those of one type. */
function withoutRecords(bytes: Uint8Array, type: number): Uint8Array<ArrayBuffer> | undefined {
  const kept: Uint8Array[] = [];
  let from = 0;
  for (let at = 0; at < bytes.length;) {
    const start = at;
    let id = bytes[at++]!;
    if (id & 0x80) id = (id & 0x7f) | ((bytes[at++]! & 0x7f) << 7);
    let length = 0;
    for (let shift = 0; shift < 28; shift += 7) {
      const byte = bytes[at++]!;
      length |= (byte & 0x7f) << shift;
      if (!(byte & 0x80)) break;
    }
    at += length;
    if (id !== type) continue;
    kept.push(bytes.subarray(from, start));
    from = at;
  }
  if (!from) return;
  kept.push(bytes.subarray(from));
  const out = new Uint8Array(kept.reduce((size, part) => size + part.length, 0));
  let size = 0;
  for (const part of kept) {
    out.set(part, size);
    size += part.length;
  }
  return out;
}

/** Tells SheetJS how Excel's built-in date formats read, as a file's own formats would. */
function withDateFormats(styles: string): string {
  const added = Object.entries(DATE_FORMATS)
    .filter(([id]) => !new RegExp(`\\bnumFmtId=["']${id}["'] [^<>]*formatCode`).test(styles))
    .filter(([id]) => !new RegExp(`formatCode=[^<>]*\\bnumFmtId=["']${id}["']`).test(styles))
    .map(([id, code]) => `<numFmt numFmtId="${id}" formatCode="${code}"/>`)
    .join('');
  const plain = styles.replace(/<(?:\w+:)?numFmts\b[^<>]*\/>/, '');
  const list = /<(?:\w+:)?numFmts\b[^<>]*>/;
  return list.test(plain)
    ? plain.replace(list, (tag) => tag + added)
    : plain.replace(/<(?:\w+:)?styleSheet\b[^<>]*>/, (tag) => `${tag}<numFmts>${added}</numFmts>`);
}

/** A formula's text result, up to the text itself. Every part stops at the next tag. */
const TEXT_RESULT =
  /(<(?:\w+:)?c\b[^<>]*\bt=["']str["'][^<>]*>\s*(?:<(?:\w+:)?f\b[^<>]*(?:\/>|>[^<]*<\/(?:\w+:)?f>)\s*)?<(?:\w+:)?v>)([^<]*)/g;

/** SheetJS decodes these twice, unlike any other text: escaped once more, they come out right. */
const encodedAgain = (xml: string) =>
  xml.replace(
    TEXT_RESULT,
    (_, start: string, text: string) =>
      start + text.replaceAll('&', '&amp;').replace(/_(?=x)/g, '_x005F_'),
  );

/** BrtHLink: SheetJS visits every cell that a link covers. */
const XLSB_LINK = 0x01ee;

async function readXlsx(entries: Entries): Promise<{ book: Workbook; stale?: boolean }> {
  const parts = sheetParts(entries);
  const extras: SheetExtra[] = [];
  let elements = 0;
  const encoder = new TextEncoder();
  const styles = entries.get('xl/styles.xml');
  if (styles) entries.set('xl/styles.xml', encoder.encode(withDateFormats(decoder.decode(styles))));
  // Patterns here stop at the next `<`, so that unclosed tags do not take quadratic time.
  for (const [name, bytes] of entries) {
    if (/^xl\/\w*sheets\/[^/]*\.bin$/i.test(name)) {
      const stripped = withoutRecords(bytes, XLSB_LINK);
      if (stripped) entries.set(name, stripped);
      continue;
    }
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
    if (xml.includes('hyperlink') || /\bt=["']str["']/.test(xml)) {
      xml = encodedAgain(xml.replace(/<(?:\w+:)?hyperlink\b[^<>]*>/g, ''));
      entries.set(name, encoder.encode(xml));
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
  // Its writer asks for all formulas to be calculated: the results it holds are placeholders.
  const stale = /<(?:\w+:)?calcPr\b[^<>]*\bfullCalcOnLoad=["'](?:1|true)["']/.test(
    decoder.decode(entries.get('xl/workbook.xml')),
  );
  const from = entries.has('xl/workbook.bin') ? 'xlsb' : 'xlsx';
  // Already unpacked, so SheetJS inflates nothing.
  return { book: fromSheetJs(parseWith(await zip(entries, () => true)), extras, from), stale };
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

/**
 * Changes, in place, what SheetJS would get wrong in a BIFF8 stream: a link that covers many
 * cells takes it cell by cell, and a reference into another file reads as one into this one.
 */
function neutralise(stream: Uint8Array): boolean {
  const view = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  /** Whether each book that references can point into is another file. */
  const other: boolean[] = [];
  let changed = false;
  for (let at = 0; at + 4 <= stream.length;) {
    const type = view.getUint16(at, true);
    const length = view.getUint16(at + 2, true);
    const start = at + 4;
    if ((at = start + length) > stream.length) break;
    if (type === 0x01b8 || type === 0x0800) {
      // The link's range (first and last row, then column) shrinks to its first cell.
      const range = start + (type === 0x0800 ? 2 : 0);
      if (range + 8 > at) continue;
      view.setUint16(range + 2, view.getUint16(range, true), true);
      view.setUint16(range + 6, view.getUint16(range + 4, true), true);
      changed = true;
    } else if (type === 0x01ae && length >= 4) {
      const kind = view.getUint16(start + 2, true);
      other.push(kind !== 0x0401 && kind !== 0x3a01);
    } else if (type === 0x0017 && length >= 2) {
      for (let entry = start + 2; entry + 6 <= at; entry += 6) {
        if (!other[view.getUint16(entry, true)]) continue;
        // No sheet: SheetJS then reads the reference as `#REF!`.
        view.setInt16(entry + 2, -1, true);
        view.setInt16(entry + 4, -1, true);
        changed = true;
      }
    }
  }
  return changed;
}

function readXls(bytes: Uint8Array): Workbook {
  let extras: SheetExtra[] = [];
  let source = bytes;
  let stream: Uint8Array | undefined;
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
    const found = CFB.find(container, '/Workbook') ?? CFB.find(container, '/Book');
    if (!found) throw new SheetError('unsupported');
    stream = Uint8Array.from(found.content);
  } else if (bytes[0] === 0x09) stream = bytes.slice();
  if (stream) {
    extras = xlsPanes(stream);
    // SheetJS also reads the bare stream, without its container.
    if (neutralise(stream)) source = stream;
  }
  return fromSheetJs(parseWith(source), extras, 'xls');
}

async function parse(
  bytes: Uint8Array<ArrayBuffer>,
  ext: string,
): Promise<{ book: Workbook; stale?: boolean }> {
  const starts = (...head: number[]) => head.every((byte, i) => bytes[i] === byte);
  const delimited = ext === 'csv' || ext === 'tsv' || ext === 'txt';
  if (!bytes.length) {
    if (delimited) return { book: { sheets: [newSheet('Sheet1')] } };
    throw new SheetError('unreadable');
  }
  if (starts(0x50, 0x4b, 0x03, 0x04)) {
    const entries = await unzip(bytes);
    const mimetype = decoder.decode(entries.get('mimetype') ?? new Uint8Array());
    if (mimetype.startsWith(ODS_MIME)) return { book: readOds(entries, MAX_CELLS) };
    if (entries.has('xl/workbook.xml') || entries.has('xl/workbook.bin')) return readXlsx(entries);
    if (entries.has('content.xml')) return { book: readOds(entries, MAX_CELLS) };
    throw new SheetError('unsupported');
  }
  if (starts(0xd0, 0xcf, 0x11, 0xe0) || (bytes[0] === 0x09 && bytes[1]! <= 0x08 && !bytes[3])) {
    return { book: readXls(bytes) };
  }
  if (!delimited) {
    // Programs that export "Excel" often write a web page or XML under that name.
    const head = decodeText(bytes.slice(0, 1024).buffer).trimStart();
    if ((ext === 'xls' || ext === 'xml') && head.startsWith('<')) return { book: readXls(bytes) };
    // A workbook format that does not open like one is damaged, not text.
    if (['xlsx', 'xlsm', 'xlsb', 'ods'].includes(ext)) throw new SheetError('unreadable');
  }
  // Decoding drops NULs, so they are looked for first. Text also has next to no other controls.
  const binary = isBinary(bytes);
  const text = decodeText(bytes.buffer);
  const start = text.slice(0, 4096);
  // eslint-disable-next-line no-control-regex
  const controls = start.match(/[\u0001-\u0008\u000e-\u001a\u001c-\u001f]/g)?.length ?? 0;
  if (binary || controls > 4) throw new SheetError('unsupported');
  return { book: { sheets: [readDelimited(text, ext === 'tsv', MAX_CELLS)] } };
}

export async function readBook(buffer: ArrayBuffer, name: string): Promise<Workbook> {
  if (buffer.byteLength > MAX_FILE_BYTES) tooLarge();
  const { book, stale } = await parse(new Uint8Array(buffer), extOf(name));
  if (!book.sheets.length) throw new SheetError('unreadable');
  if (book.sheets.reduce((total, sheet) => total + countCells(sheet), 0) > MAX_CELLS) tooLarge();
  const cached: Cached = stale ? 'replace' : 'check';
  return recalc(book, cached);
}

/** The name as a sheet may be called in a file, unlike the others in `book`. */
function cleanName(book: Workbook, name: string, index: number): string {
  const base =
    name
      .replace(/[[\]:*?/\\]/g, '_')
      .slice(0, 31)
      .replace(/^'+|'+$/g, '')
      .trim() || 'Sheet';
  // Cutting may have split a character in two.
  const whole = (text: string) => text.replace(/\p{Surrogate}/gu, '');
  let next = whole(base);
  for (let n = 2; sheetNameProblem(book, next, index); n++) {
    next = `${whole(base.slice(0, 31 - ` (${n})`.length))} (${n})`;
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

interface Limits {
  rows: number;
  cols: number;
  text: number;
  tooLong: string;
  /** How the format writes a character that would not be read back. */
  escape?: (text: string) => string;
}

const XLSX_LIMITS: Limits = {
  rows: MAX_ROWS,
  cols: MAX_COLS,
  text: MAX_TEXT,
  tooLong: 'A cell holds more text than Excel allows',
  // `_x000D_` in a file stands for the character with that code.
  escape: (text) => text.replace(/_(?=x[\dA-Fa-f]{4}_)/g, '_x005F_'),
};

const XLS_LIMITS: Limits = {
  rows: 65_536,
  cols: 256,
  text: MAX_XLS_TEXT,
  tooLong: 'Some text is too long for .xls. Save as .xlsx',
};

function textCell(text: string, { text: longest, tooLong, escape }: Limits): CellObject {
  if (text.length > longest) tooLarge(tooLong);
  // Half a character, or one XML forbids, would make the file unreadable.
  const clean = text.replace(/[\p{Surrogate}\ufffe\uffff]/gu, '\ufffd');
  return { t: 's', v: escape ? escape(clean) : clean };
}

function toSheetJs(cell: Cell, limits: Limits): CellObject {
  const { value, formula, format, error, array } = cell;
  const saved = formula === undefined ? 'value' : savedAs(cell);
  if (saved === 'text') return textCell(`=${formula}`, limits);
  let out: CellObject;
  if (error) out = { t: 'e', v: error === UNKNOWN ? 15 : errorCode(error) };
  else if (typeof value === 'number') {
    out = Number.isFinite(value) ? { t: 'n', v: value } : { t: 'e', v: 36 };
  } else if (typeof value === 'boolean') out = { t: 'b', v: value };
  else if (typeof value === 'string') out = textCell(value, limits);
  else out = { t: 'z' };
  if (format) out.z = format;
  if (saved === 'formula') {
    const stored = addPrefixes(formula!);
    out.f = limits.escape ? limits.escape(stored) : stored;
    if (array) out.F = array;
  }
  return out;
}

function toWorkBook(book: Workbook, limits: Limits): WorkBook {
  resetFormats();
  let area = 0;
  const sheets = book.sheets.map((sheet) => {
    const { rows, cols } = extent(sheet);
    if (rows > limits.rows || cols > limits.cols) {
      tooLarge(`This format holds at most ${limits.rows} rows and ${limits.cols} columns`);
    }
    if ((area += rows * cols) > MAX_GRID) tooLarge('The cells are too far apart to save as Excel');
    // SheetJS expects an array for every row in range, empty ones too.
    const data: CellObject[][] = Array.from({ length: rows }, () => []);
    eachCell(sheet, (cell, row, col) => (data[row]![col] = toSheetJs(cell, limits)));
    const ws: WorkSheet = { '!data': data };
    if (rows) ws['!ref'] = `A1:${cellName(rows - 1, cols - 1)}`;
    ws['!merges'] = sheet.merges?.map(({ r0, c0, r1, c1 }) => ({
      s: { r: r0, c: c0 },
      e: { r: r1, c: c1 },
    }));
    const columns: NonNullable<WorkSheet['!cols']> = [];
    for (const [col, px] of Object.entries(sheet.colWidths ?? {})) {
      columns[Number(col)] = { width: px / CHAR_PX };
    }
    for (const col of sheet.hiddenCols ?? []) columns[col] = { ...columns[col], hidden: true };
    if (columns.length) ws['!cols'] = columns;
    const lines: NonNullable<WorkSheet['!rows']> = [];
    for (const [row, px] of Object.entries(sheet.rowHeights ?? {})) {
      lines[Number(row)] = { hpt: (px * 3) / 4 };
    }
    for (const row of sheet.hiddenRows ?? []) lines[row] = { ...lines[row], hidden: true };
    if (lines.length) ws['!rows'] = lines;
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
  const source = toWorkBook(book, XLSX_LIMITS);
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
  if (book.sheets.some((sheet) => (sheet.merges?.length ?? 0) > MAX_XLS_MERGES)) {
    tooLarge('Too many merged cells for .xls. Save as .xlsx');
  }
  const source = toWorkBook(book, XLS_LIMITS);
  // SheetJS searches the shared string table from the start for every cell, but without the
  // table it keeps only 255 characters of a text.
  const bookSST = Object.values(source.Sheets).some((sheet) =>
    sheet['!data']!.some((row) =>
      row.some((cell) => cell?.t === 's' && (cell.v as string).length > 255),
    ),
  );
  const options = { bookType: 'biff8', type: 'array', bookSST } as const;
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
