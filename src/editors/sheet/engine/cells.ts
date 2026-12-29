import { MAX_COLS, type Cell, type Cells, type Range, type Sheet, type Workbook } from './types';

/** Rows in one block of `Cells`. */
const BLOCK = 64;

const blockOf = (row: number) => Math.floor(row / BLOCK);
const slotOf = (row: number, col: number) => (row % BLOCK) * MAX_COLS + col;

export const getCell = (sheet: Sheet, row: number, col: number): Cell | undefined =>
  sheet.cells.get(blockOf(row))?.get(slotOf(row, col));

/** Every cell, in no particular order. */
export function eachCell(sheet: Sheet, visit: (cell: Cell, row: number, col: number) => void) {
  for (const [block, cells] of sheet.cells) {
    for (const [slot, cell] of cells) {
      visit(cell, block * BLOCK + Math.floor(slot / MAX_COLS), slot % MAX_COLS);
    }
  }
}

/** Puts a cell into storage that belongs to the caller alone, as when a sheet is built. */
export function putCell(sheet: Sheet, row: number, col: number, cell: Cell) {
  let block = sheet.cells.get(blockOf(row));
  if (!block) sheet.cells.set(blockOf(row), (block = new Map()));
  block.set(slotOf(row, col), cell);
  if (row >= sheet.rows) sheet.rows = row + 1;
  if (col >= sheet.cols) sheet.cols = col + 1;
}

export const newSheet = (name: string): Sheet => ({ name, rows: 0, cols: 0, cells: new Map() });

export function countCells(sheet: Sheet): number {
  let count = 0;
  for (const block of sheet.cells.values()) count += block.size;
  return count;
}

/** The rows and columns that cells and merges reach, unlike `rows` and `cols` after clearing. */
export function extent(sheet: Sheet): { rows: number; cols: number } {
  let rows = 0;
  let cols = 0;
  const reach = (row: number, col: number) => {
    if (row >= rows) rows = row + 1;
    if (col >= cols) cols = col + 1;
  };
  eachCell(sheet, (_, row, col) => reach(row, col));
  for (const merge of sheet.merges ?? []) reach(merge.r1, merge.c1);
  return { rows, cols };
}

/** Merges as Excel accepts them: of more than one cell, none overlapping. */
export function validMerges(merges: Range[]): Range[] {
  // Those kept so far that may still reach down, by column: they never overlap.
  const open: Range[] = [];
  return [...merges]
    .sort((a, b) => a.r0 - b.r0)
    .filter((merge) => {
      if (merge.r0 === merge.r1 && merge.c0 === merge.c1) return false;
      for (;;) {
        let low = 0;
        for (let high = open.length; low < high;) {
          const mid = (low + high) >> 1;
          if (open[mid]!.c0 <= merge.c1) low = mid + 1;
          else high = mid;
        }
        const nearest = open[low - 1];
        if (!nearest || nearest.c1 < merge.c0) {
          open.splice(low, 0, merge);
          return true;
        }
        if (nearest.r1 >= merge.r0) return false;
        open.splice(low - 1, 1);
      }
    });
}

/** The cells inside `range`, row by row. */
export function cellsIn(
  sheet: Sheet,
  range: Range,
  visit: (cell: Cell, row: number, col: number) => void,
) {
  const r1 = Math.min(range.r1, sheet.rows - 1);
  const c1 = Math.min(range.c1, sheet.cols - 1);
  const { r0, c0 } = range;
  if (r1 < r0 || c1 < c0) return;
  const area = (r1 - r0 + 1) * (c1 - c0 + 1);
  // Walking a small area is quicker than searching the cells; a large empty one is not.
  if (area <= 4096 || area <= 4 * countCells(sheet)) {
    for (let row = r0; row <= r1; row++) {
      const block = sheet.cells.get(blockOf(row));
      if (!block) continue;
      for (let col = c0; col <= c1; col++) {
        const cell = block.get(slotOf(row, col));
        if (cell) visit(cell, row, col);
      }
    }
    return;
  }
  const found: [number, number, Cell][] = [];
  eachCell(sheet, (cell, row, col) => {
    if (row >= r0 && row <= r1 && col >= c0 && col <= c1) found.push([row, col, cell]);
  });
  found.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (const [row, col, cell] of found) visit(cell, row, col);
}

/** A new version of a workbook: copies only the sheets and blocks that are written to. */
export interface Draft {
  book: Workbook;
  set(sheet: number, row: number, col: number, cell: Cell | undefined): void;
  /** The sheet, copied so that its own properties can be replaced. */
  own(sheet: number): Sheet;
}

export function draft(source: Workbook): Draft {
  const book: Workbook = { ...source, sheets: [...source.sheets] };
  const sheets = new Set<Sheet>();
  const blocks = new Set<Map<number, Cell>>();
  const own = (index: number) => {
    let sheet = book.sheets[index]!;
    if (!sheets.has(sheet)) {
      sheet = book.sheets[index] = { ...sheet, cells: new Map(sheet.cells) as Cells };
      sheets.add(sheet);
    }
    return sheet;
  };
  return {
    book,
    own,
    set(index, row, col, cell) {
      const sheet = own(index);
      let block = sheet.cells.get(blockOf(row));
      if (!block && !cell) return;
      if (!block || !blocks.has(block)) {
        block = new Map(block);
        blocks.add(block);
        sheet.cells.set(blockOf(row), block);
      }
      if (cell) {
        block.set(slotOf(row, col), cell);
        if (row >= sheet.rows) sheet.rows = row + 1;
        if (col >= sheet.cols) sheet.cols = col + 1;
      } else {
        block.delete(slotOf(row, col));
        if (!block.size) sheet.cells.delete(blockOf(row));
      }
    },
  };
}
