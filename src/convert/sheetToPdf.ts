import {
  display,
  eachCell,
  getCell,
  read,
  SheetError,
  type Sheet,
  type Workbook,
} from '../editors/sheet/engine';
import { createLineDrawer, type Draw } from './lineRender';
import { textNode } from './pdfContent';
import { createPdfBlob } from './pdfEngine';
import type { Convert } from './registry';

// Sheets as tables of real text. Columns are sized to their content; a sheet wider than the
// page goes left to right across pages before it goes on down.

/** Empty cells included. pdfmake lays out on the main thread, about 0.2 ms a cell. */
export const MAX_PDF_CELLS = 20_000;
/** A longer run of empty rows or columns is cut to one, or it would make blank pages. */
const MAX_EMPTY_RUN = 3;
/** Cells in scripts the PDF font lacks are drawn as pictures, which cost far more. */
const MAX_DRAWN = 4000;

const SIZE = 8;
const MARGIN = 36;
const A4 = [595.28, 841.89] as const;
/** A column is this wide at least and at most, without its padding. */
const NARROW = 14;
const BROAD = 220;
const PADDING = 3;
/** Padding on both sides and the line between columns. */
const GUTTER = 2 * PADDING + 0.5;
const LINE = 1.25 * SIZE;
const ROW_EXTRA = 2.5;
const HEADING = 22;

/** An estimate, on the generous side, of a text's width in Roboto at `SIZE`. */
function textWidth(text: string): number {
  let em = 0;
  for (const char of text) {
    if (/[ .,:;'!|il]/.test(char)) em += 0.3;
    else if (/[mwMW@%]/.test(char)) em += 0.9;
    else if (/[A-Z]/.test(char)) em += 0.66;
    else em += char.codePointAt(0)! >= 0x2e80 ? 1.05 : 0.57;
  }
  return em * SIZE;
}

interface Grid {
  text: string[][];
  numbers: boolean[][];
  header: boolean;
}

/** The rows or columns to print, given those that show something. */
function printed(used: Set<number>): number[] {
  const out: number[] = [];
  let next = 0;
  for (const index of [...used].sort((a, b) => a - b)) {
    if (index - next > MAX_EMPTY_RUN) out.push(next);
    else for (let empty = next; empty < index; empty++) out.push(empty);
    out.push(index);
    next = index + 1;
  }
  return out;
}

function shownArea(book: Workbook, sheet: Sheet) {
  const rows = new Set<number>();
  const cols = new Set<number>();
  eachCell(sheet, (cell, row, col) => {
    if (display(cell, book) === '') return;
    rows.add(row);
    cols.add(col);
  });
  return { rows: printed(rows), cols: printed(cols) };
}

function gridOf(book: Workbook, sheet: Sheet, rows: number[], cols: number[]): Grid {
  const text: string[][] = [];
  const numbers: boolean[][] = [];
  let header = rows.length > 1;
  let named = false;
  rows.forEach((row, r) => {
    text.push([]);
    numbers.push([]);
    for (const col of cols) {
      const cell = getCell(sheet, row, col);
      // Composed accents are in the font more often than combining ones.
      const shown = display(cell, book).normalize('NFC').replaceAll('\t', '    ');
      text[r]!.push(shown);
      numbers[r]!.push(typeof cell?.value === 'number');
      if (r === 0 && shown !== '') {
        named = true;
        header &&= typeof cell?.value === 'string';
      }
    }
  });
  return { text, numbers, header: header && named };
}

/** Column indexes in groups that each fit across a page. */
function bandsOf(widths: number[], room: number): number[][] {
  const bands: number[][] = [];
  let used = Infinity;
  widths.forEach((width, col) => {
    if (used + width + GUTTER > room) {
      bands.push([]);
      used = 0;
    }
    bands.at(-1)!.push(col);
    used += width + GUTTER;
  });
  return bands;
}

const rowHeight = (cells: string[], widths: number[]) =>
  ROW_EXTRA +
  LINE *
    cells.reduce((most, cell, col) => {
      const lines = cell
        .split('\n')
        // Words do not fill a line exactly.
        .reduce((sum, line) => sum + Math.max(Math.ceil(textWidth(line) / widths[col]!), 1), 0);
      return Math.max(most, lines);
    }, 1);

/** Rows in runs that each fit down a page. */
function chunksOf(grid: Grid, widths: number[], room: number): number[][] {
  const first = grid.header ? 1 : 0;
  const space = room - HEADING - (grid.header ? rowHeight(grid.text[0]!, widths) : 0);
  const chunks: number[][] = [[]];
  let used = 0;
  for (let row = first; row < grid.text.length; row++) {
    const height = rowHeight(grid.text[row]!, widths);
    if (used + height > space && used) {
      chunks.push([]);
      used = 0;
    }
    chunks.at(-1)!.push(row);
    used += height;
  }
  return chunks;
}

type Node = Record<string, unknown>;

interface Section {
  landscape: boolean;
  content: Node[];
}

function section(name: string, grid: Grid, draw: Draw): Section {
  const cols = grid.text[0]?.length ?? 0;
  const natural = Array.from({ length: cols }, (_, col) => {
    let widest = NARROW;
    for (const row of grid.text) {
      for (const line of row[col]!.split('\n')) widest = Math.max(widest, textWidth(line));
    }
    return Math.min(Math.ceil(widest), BROAD);
  });
  const width = natural.reduce((sum, w) => sum + w + GUTTER, 0);
  const height = grid.text.length * (LINE + ROW_EXTRA);
  const landscape = width > height || width > A4[0] - 2 * MARGIN;
  const [pageWidth, pageHeight] = landscape ? [A4[1], A4[0]] : A4;
  const room = pageWidth - 2 * MARGIN;
  const widths = natural.map((w) => Math.min(w, room - GUTTER));

  const cellNode = (row: number, col: number): Node => {
    const bold = grid.header && row === 0;
    const style = { width: widths[col]!, size: SIZE, bold };
    return {
      ...textNode([{ text: grid.text[row]![col]! }], style, draw),
      bold,
      ...(bold && { fillColor: '#eeeeee' }),
      ...(grid.numbers[row]![col] && { alignment: 'right' }),
    };
  };
  const table = (rows: number[], band: number[]): Node => ({
    table: {
      headerRows: grid.header ? 1 : 0,
      widths: band.map((col) => widths[col]!),
      body: (grid.header ? [0, ...rows] : rows).map((row) => band.map((col) => cellNode(row, col))),
    },
    layout: {
      hLineWidth: () => 0.5,
      vLineWidth: () => 0.5,
      hLineColor: () => '#bbbbbb',
      vLineColor: () => '#bbbbbb',
      paddingLeft: () => PADDING,
      paddingRight: () => PADDING,
      paddingTop: () => 1,
      paddingBottom: () => 0,
    },
  });

  const title = textNode([{ text: name }], { width: room, size: 10, bold: true }, draw);
  const content: Node[] = [{ ...title, fontSize: 10, bold: true, margin: [0, 0, 0, 6] }];
  if (!cols) return { landscape, content };
  const bands = bandsOf(widths, room);
  // One band breaks pages by itself; several need the same rows on their pages.
  const chunks =
    bands.length === 1
      ? [grid.text.map((_, row) => row).slice(grid.header ? 1 : 0)]
      : chunksOf(grid, widths, pageHeight - 2 * MARGIN);
  chunks.forEach((rows, i) => {
    bands.forEach((band, j) => {
      content.push({ ...table(rows, band), ...((i || j) && { pageBreak: 'before' }) });
    });
  });
  return { landscape, content };
}

const orientation = (landscape: boolean) => (landscape ? 'landscape' : 'portrait');

/** The pdfmake document for the visible sheets. */
export function sheetDocument(book: Workbook, title: string, draw: Draw) {
  const visible = book.sheets.filter((sheet) => !sheet.hidden);
  let cells = 0;
  const sized = visible.map((sheet) => {
    const area = shownArea(book, sheet);
    cells += area.rows.length * area.cols.length;
    if (cells > MAX_PDF_CELLS) {
      const limit = MAX_PDF_CELLS.toLocaleString('en');
      throw new SheetError('too-large', `Too large for a PDF: at most ${limit} cells`);
    }
    return { sheet, ...area };
  });
  const sections = sized.map(({ sheet, rows, cols }) =>
    section(sheet.name.normalize('NFC'), gridOf(book, sheet, rows, cols), draw),
  );
  return {
    info: { title },
    pageSize: 'A4',
    pageOrientation: orientation(!!sections[0]?.landscape),
    pageMargins: MARGIN,
    defaultStyle: { fontSize: SIZE, lineHeight: 1.05 },
    content: sections.flatMap(({ landscape, content: [heading, ...rest] }, i) => [
      i ? { ...heading, pageBreak: 'before', pageOrientation: orientation(landscape) } : heading,
      ...rest,
    ]),
  };
}

export const sheetToPdf =
  (from: string): Convert =>
  async (input, name) => {
    const book = await read(input, `${name}.${from}`);
    // A first pass finds out whether anything must be drawn, as for notes.
    let drawn = 0;
    const plain = sheetDocument(book, name, () => {
      drawn++;
      return [];
    });
    if (drawn > MAX_DRAWN) {
      throw new SheetError('too-large', 'Too much text in other scripts for one PDF');
    }
    return createPdfBlob(drawn ? sheetDocument(book, name, await createLineDrawer()) : plain);
  };
