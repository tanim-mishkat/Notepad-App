import { apply, carry, rework, type Change, type Place } from './calc';
import { eachCell, getCell, newSheet, putCell } from './cells';
import { dateParts, inputOf, isDateFormat, parseInput, serialOf } from './format';
import { compare } from './functions';
import { compile } from './parse';
import { printRef, renameRefs, shiftRefs, spliceRefs, spliceSpan, tokenize } from './refs';
import type { Splice } from './refs';
import { MAX_CELLS, MAX_COLS, MAX_ROWS, SheetError } from './types';
import type { Cell, Range, Sheet, Workbook } from './types';

// Every edit is a pure function: it returns a new workbook that shares what did not change.

const MAX_TEXT = 32_767;
const invalid = (message?: string): never => {
  throw new SheetError('invalid', message);
};
const tooLarge = (message?: string): never => {
  throw new SheetError('too-large', message);
};

const sheetAt = (book: Workbook, index: number): Sheet => book.sheets[index] ?? invalid();

function checkPosition(row: number, col: number) {
  if (!(row >= 0 && row < MAX_ROWS && col >= 0 && col < MAX_COLS)) invalid();
}

/** Function names, references and booleans in capitals, as a spreadsheet shows them. */
function tidy(formula: string): string {
  try {
    compile(formula);
  } catch {
    return formula;
  }
  return tokenize(formula)
    .map((token) =>
      token.type === 'ref'
        ? printRef(token)
        : token.type === 'func' || token.type === 'boolean'
          ? token.text.toUpperCase()
          : token.text,
    )
    .join('');
}

/** The format a result would be unreadable without. */
function formatFor(formula: string): string | undefined {
  try {
    const { node } = compile(formula);
    if (node.type !== 'call') return;
    if (node.name === 'DATE' || node.name === 'TODAY') return 'yyyy-mm-dd';
    if (node.name === 'NOW') return 'yyyy-mm-dd hh:mm';
  } catch {
    return;
  }
}

const withFormat = (cell: Cell, format: string | undefined): Cell =>
  format ? { ...cell, format } : cell;

/** The cell that typing `input` over `old` gives. */
function typed(book: Workbook, old: Cell | undefined, input: string): Cell | undefined {
  // Leaving the edit box unchanged must not lose what the box cannot show.
  if (old && input === inputOf(old, book)) return old;
  if (input.length > MAX_TEXT) tooLarge('A cell holds at most 32,767 characters');
  const format = old?.format;
  if (format === '@' && input !== '') {
    return { value: input.startsWith("'") ? input.slice(1) : input, format };
  }
  const parsed = parseInput(input, book.date1904);
  if (parsed.formula !== undefined) {
    const formula = tidy(parsed.formula);
    return withFormat({ value: null, formula }, format ?? formatFor(formula));
  }
  if (parsed.value === null) return format ? { value: null, format } : undefined;
  return withFormat({ value: parsed.value }, parsed.format ?? format);
}

export function setCell(
  book: Workbook,
  sheet: number,
  row: number,
  col: number,
  input: string,
): Workbook {
  checkPosition(row, col);
  const old = getCell(sheetAt(book, sheet), row, col);
  const cell = typed(book, old, input);
  return cell === old ? book : apply(book, sheet, [[row, col, cell]]);
}

export function clearRange(book: Workbook, sheet: number, range: Range): Workbook {
  const changes: Change[] = [];
  eachCell(sheetAt(book, sheet), (cell, row, col) => {
    if (row < range.r0 || row > range.r1 || col < range.c0 || col > range.c1) return;
    if (!cell.format) changes.push([row, col, undefined]);
    else if (cell.value !== null || cell.formula !== undefined || cell.error) {
      changes.push([row, col, { value: null, format: cell.format }]);
    }
  });
  return apply(book, sheet, changes);
}

/**
 * Writes rows of typed texts from `at` on. Give `from`, where they were copied, to have the
 * relative references in their formulas follow the move.
 */
export function pasteCells(
  book: Workbook,
  sheet: number,
  at: { row: number; col: number },
  values: string[][],
  from?: { row: number; col: number },
): Workbook {
  const target = sheetAt(book, sheet);
  checkPosition(at.row, at.col);
  const width = values.reduce((most, row) => Math.max(most, row.length), 0);
  if (at.row + values.length > MAX_ROWS || at.col + width > MAX_COLS) tooLarge();
  if (values.reduce((total, row) => total + row.length, 0) > MAX_CELLS) tooLarge();
  const changes: Change[] = [];
  values.forEach((line, r) => {
    line.forEach((text, c) => {
      const [row, col] = [at.row + r, at.col + c];
      let input = text;
      if (from && text.startsWith('=') && text.length > 1) {
        input = `=${shiftRefs(text.slice(1), at.row - from.row, at.col - from.col)}`;
      }
      const old = getCell(target, row, col);
      const cell = typed(book, old, input);
      if (cell !== old) changes.push([row, col, cell]);
    });
  });
  return apply(book, sheet, changes);
}

/** A copy of a cell moved by this much. */
function moved(cell: Cell, rows: number, cols: number): Cell {
  if (cell.formula === undefined) return cell;
  const copy: Cell = { ...cell, formula: shiftRefs(cell.formula, rows, cols) };
  // A file's cached result belongs to the place it was in.
  if (cell.unsupported) {
    delete copy.unsupported;
    delete copy.array;
  }
  return copy;
}

const round15 = (n: number) => Number(n.toPrecision(15));

/** How the numbers of a line go on, if they form a series. */
function series(book: Workbook, cells: (Cell | undefined)[]) {
  const numbers = cells.map((cell) =>
    cell?.formula === undefined && typeof cell?.value === 'number' ? cell.value : undefined,
  );
  if (numbers.some((n) => n === undefined)) return;
  const [first, second] = numbers as number[];
  const isDate = cells.every((cell) => isDateFormat(cell!.format));
  // A lone number is copied; a lone date counts on by a day.
  if (second === undefined) return isDate ? (k: number) => first! + k : undefined;
  const steps = (list: number[]) => {
    const step = list[1]! - list[0]!;
    return list.every((n, i) => !i || round15(n - list[i - 1]!) === round15(step))
      ? step
      : undefined;
  };
  if (isDate) {
    // The same day of following months, which are not equally long.
    const parts = (numbers as number[]).map((n) => dateParts(n, book.date1904));
    if (parts.every((p) => p && p.d === parts[0]!.d)) {
      const months = steps(parts.map((p) => p!.y * 12 + p!.m));
      const { y, m, d } = parts[0]!;
      if (months) return (k: number) => serialOf(y, m + months * k, d, book.date1904);
    }
  }
  const step = steps(numbers as number[]);
  if (step !== undefined) return (k: number) => round15(first! + step * k);
}

/** Drags `source` over `target`, which contains it and extends it down, up or sideways. */
export function fill(book: Workbook, sheet: number, source: Range, target: Range): Workbook {
  const data = sheetAt(book, sheet);
  checkPosition(target.r0, target.c0);
  checkPosition(target.r1, target.c1);
  const vertical = target.r0 < source.r0 || target.r1 > source.r1;
  const sideways = target.c0 < source.c0 || target.c1 > source.c1;
  if (vertical && sideways) invalid();
  if ((target.r1 - target.r0 + 1) * (target.c1 - target.c0 + 1) > MAX_CELLS) tooLarge();
  const [start, end] = vertical ? [source.r0, source.r1] : [source.c0, source.c1];
  const [from, to] = vertical ? [target.r0, target.r1] : [target.c0, target.c1];
  const [first, last] = vertical ? [source.c0, source.c1] : [source.r0, source.r1];
  const length = end - start + 1;
  const changes: Change[] = [];
  for (let line = first; line <= last; line++) {
    const cells = Array.from({ length }, (_, i) =>
      vertical ? getCell(data, start + i, line) : getCell(data, line, start + i),
    );
    const next = series(book, cells);
    for (let at = from; at <= to; at++) {
      if (at >= start && at <= end) continue;
      const k = at - start;
      const index = ((k % length) + length) % length;
      const origin = cells[index];
      const delta = k - index;
      const cell = next
        ? { ...origin!, value: next(k) }
        : origin && moved(origin, vertical ? delta : 0, vertical ? 0 : delta);
      changes.push(vertical ? [at, line, cell] : [line, at, cell]);
    }
  }
  return apply(book, sheet, changes);
}

const overlaps = (a: Range, b: Range) =>
  a.r0 <= b.r1 && a.r1 >= b.r0 && a.c0 <= b.c1 && a.c1 >= b.c0;

/**
 * Reorders the rows of `range` by the column `col`: numbers, then text, booleans and errors,
 * reversed for `desc`, with empty cells last either way.
 */
export function sortRange(
  book: Workbook,
  sheet: number,
  range: Range,
  col: number,
  direction: 'asc' | 'desc',
  hasHeader: boolean,
): Workbook {
  const data = sheetAt(book, sheet);
  if (data.merges?.some((merge) => overlaps(merge, range))) {
    invalid('Unmerge the cells before sorting');
  }
  const top = range.r0 + (hasHeader ? 1 : 0);
  const bottom = Math.min(range.r1, data.rows - 1);
  const right = Math.min(range.c1, data.cols - 1);
  if (bottom <= top) return book;
  const key = (row: number) => {
    const cell = getCell(data, row, col);
    if (cell?.error) return { rank: 3, value: cell.error };
    const value = cell?.value ?? null;
    if (value === null || value === '') return undefined;
    return { rank: typeof value === 'number' ? 0 : typeof value === 'string' ? 1 : 2, value };
  };
  const sign = direction === 'asc' ? 1 : -1;
  const order = Array.from({ length: bottom - top + 1 }, (_, i) => ({
    row: top + i,
    key: key(top + i),
  })).sort((a, b) => {
    if (!a.key || !b.key) return Number(!a.key) - Number(!b.key);
    return sign * (a.key.rank - b.key.rank || compare(a.key.value, b.key.value));
  });
  const changes: Change[] = [];
  order.forEach(({ row }, i) => {
    const to = top + i;
    if (to === row) return;
    for (let c = range.c0; c <= right; c++) {
      const cell = getCell(data, row, c);
      if (cell?.array) invalid('An array formula cannot be sorted');
      const next =
        cell?.formula === undefined
          ? cell
          : { ...cell, formula: shiftRefs(cell.formula, to - row, 0) };
      if (next || getCell(data, to, c)) changes.push([to, c, next]);
    }
  });
  return apply(book, sheet, changes);
}

/** Indexes that rows or columns are kept under, after some of them moved. */
function spliceKeys<T>(of: Record<number, T>, splice: Splice): Record<number, T> {
  const next: Record<number, T> = {};
  for (const [key, value] of Object.entries(of) as [string, T][]) {
    const span = spliceSpan(Number(key), Number(key), splice);
    if (span) next[span[0]] = value;
  }
  return next;
}

const spliceList = (list: number[], splice: Splice) =>
  list.flatMap((i) => spliceSpan(i, i, splice)?.[0] ?? []);

/** The merges, frozen panes, sizes and hidden lines of a sheet whose rows or columns moved. */
function spliceLayout(sheet: Sheet, splice: Splice) {
  const { axis, at, count } = splice;
  if (sheet.merges) {
    sheet.merges = sheet.merges.flatMap((merge) => {
      const [low, high] = axis === 'row' ? [merge.r0, merge.r1] : [merge.c0, merge.c1];
      const span = spliceSpan(low, high, splice);
      if (!span) return [];
      const next =
        axis === 'row'
          ? { ...merge, r0: span[0], r1: span[1] }
          : { ...merge, c0: span[0], c1: span[1] };
      return next.r0 === next.r1 && next.c0 === next.c1 ? [] : [next];
    });
  }
  const moved = (size: number) =>
    at < size ? (count > 0 ? size + count : size - Math.min(-count, size - at)) : size;
  const frozen = axis === 'row' ? 'frozenRows' : 'frozenCols';
  if (sheet[frozen]) sheet[frozen] = moved(sheet[frozen]);
  if (sheet.padded) {
    const side = axis === 'row' ? 'rows' : 'cols';
    sheet.padded = { ...sheet.padded, [side]: moved(sheet.padded[side]) };
  }
  if (axis === 'row') {
    if (sheet.rowHeights) sheet.rowHeights = spliceKeys(sheet.rowHeights, splice);
    if (sheet.hiddenRows) sheet.hiddenRows = spliceList(sheet.hiddenRows, splice);
  } else {
    if (sheet.colWidths) sheet.colWidths = spliceKeys(sheet.colWidths, splice);
    if (sheet.hiddenCols) sheet.hiddenCols = spliceList(sheet.hiddenCols, splice);
  }
}

/** Picks out the cells a formula reads, by sheet name in lower case. */
type Reads = (sheet: string, range: Range) => boolean;

function reads(formula: string, host: string, test: Reads): boolean {
  try {
    const { refs } = compile(formula);
    return refs.some(({ sheet = host, range }) => test(sheet.toLowerCase(), range));
  } catch {
    return false;
  }
}

/**
 * The sheets with each formula rewritten; those without a change are shared. `stale` collects
 * the cells whose result may no longer hold: those that lost a reference, and those that read
 * what `affected` picks.
 */
function mapFormulas(
  sheets: Sheet[],
  change: (formula: string, host: string) => string,
  affected: Reads,
): { sheets: Sheet[]; stale: Set<Cell> } {
  const stale = new Set<Cell>();
  const mapped = sheets.map((sheet) => {
    let cells: Sheet['cells'] | undefined;
    for (const [key, block] of sheet.cells) {
      let copy: typeof block | undefined;
      for (const [slot, cell] of block) {
        if (cell.formula === undefined) continue;
        const formula = change(cell.formula, sheet.name);
        const array = cell.array && change(cell.array, sheet.name);
        let next = cell;
        if (formula !== cell.formula || array !== cell.array) {
          next = { ...cell, formula, ...(array && { array }) };
          copy ??= new Map(block);
          copy.set(slot, next);
        }
        const lost = formula !== cell.formula && formula.includes('#REF!');
        if (!cell.unsupported && (lost || reads(cell.formula, sheet.name, affected))) {
          stale.add(next);
        }
      }
      if (copy) (cells ??= new Map(sheet.cells)).set(key, copy);
    }
    return cells ? { ...sheet, cells } : sheet;
  });
  return { sheets: mapped, stale };
}

/** Recalculates the stale cells, wherever they now are, and what depends on them. */
function reworked(book: Workbook, stale: Set<Cell>): Workbook {
  const places: Place[] = [];
  if (stale.size) {
    book.sheets.forEach((sheet, s) => {
      eachCell(sheet, (cell, row, col) => {
        if (stale.has(cell)) places.push([s, row, col]);
      });
    });
  }
  return rework(book, places);
}

function splice(book: Workbook, index: number, axis: 'row' | 'col', at: number, count: number) {
  const source = sheetAt(book, index);
  const max = axis === 'row' ? MAX_ROWS : MAX_COLS;
  if (!(Number.isInteger(at) && Number.isInteger(count) && at >= 0 && at < max && count)) invalid();
  const change: Splice = { axis, at, count: Math.max(count, at - max) };
  const target = source.name.toLowerCase();
  // A range that moves as a whole gives what it gave; one that grows or shrinks may not.
  const resized: Reads = (sheet, range) => {
    if (sheet !== target) return false;
    const [low, high] = axis === 'row' ? [range.r0, range.r1] : [range.c0, range.c1];
    if (low === 0 && high === max - 1) return true;
    if (change.count < 0) return low < at - change.count && high >= at;
    return (low < at && high >= at) || high + change.count >= max;
  };
  const { sheets, stale } = mapFormulas(
    book.sheets,
    (formula, host) => {
      // A formula on another sheet can only reach this one by name.
      if (host !== source.name && !formula.includes('!')) return formula;
      return spliceRefs(formula, host, source.name, change);
    },
    resized,
  );

  const old = sheets[index]!;
  const sheet: Sheet = { ...old, rows: 0, cols: 0, cells: new Map() };
  eachCell(old, (cell, row, col) => {
    const position = axis === 'row' ? row : col;
    const span = spliceSpan(position, position, change);
    if (!span) {
      // Deleted; or pushed off the sheet, which must not happen quietly.
      if (count > 0) tooLarge('There is no room to insert: cells would fall off the sheet');
      return;
    }
    putCell(sheet, axis === 'row' ? span[0] : row, axis === 'col' ? span[0] : col, cell);
  });
  spliceLayout(sheet, change);
  sheets[index] = sheet;
  return reworked({ ...book, sheets }, stale);
}

export const insertRows = (book: Workbook, sheet: number, at: number, count = 1) =>
  splice(book, sheet, 'row', at, Math.max(count, 0));
export const deleteRows = (book: Workbook, sheet: number, at: number, count = 1) =>
  splice(book, sheet, 'row', at, -Math.max(count, 0));
export const insertCols = (book: Workbook, sheet: number, at: number, count = 1) =>
  splice(book, sheet, 'col', at, Math.max(count, 0));
export const deleteCols = (book: Workbook, sheet: number, at: number, count = 1) =>
  splice(book, sheet, 'col', at, -Math.max(count, 0));

/** Why a sheet cannot be called this, if it cannot. */
export function sheetNameProblem(book: Workbook, name: string, index?: number): string | undefined {
  if (!name.trim()) return 'A sheet needs a name';
  if (name.length > 31) return 'A sheet name has at most 31 characters';
  if (/[[\]:*?/\\]/.test(name)) return 'A sheet name cannot hold [ ] : * ? / or \\';
  if (name.startsWith("'") || name.endsWith("'")) {
    return 'A sheet name cannot begin or end with an apostrophe';
  }
  if (name.toLowerCase() === 'history') return 'Excel keeps the name History to itself';
  const lower = name.toLowerCase();
  if (book.sheets.some((sheet, i) => i !== index && sheet.name.toLowerCase() === lower)) {
    return 'Another sheet has this name';
  }
}

/** Formulas that name a sheet before there is one find it once there is. */
const names =
  (name: string): Reads =>
  (sheet) =>
    sheet === name.toLowerCase();

export function addSheet(book: Workbook, name?: string): Workbook {
  if (name === undefined) {
    let n = book.sheets.length + 1;
    while (sheetNameProblem(book, `Sheet${n}`)) n++;
    name = `Sheet${n}`;
  }
  const problem = sheetNameProblem(book, name);
  if (problem) invalid(problem);
  const { sheets, stale } = mapFormulas(book.sheets, (formula) => formula, names(name));
  return reworked({ ...book, sheets: [...sheets, newSheet(name)] }, stale);
}

export function renameSheet(book: Workbook, sheet: number, name: string): Workbook {
  const old = sheetAt(book, sheet).name;
  if (name === old) return book;
  const problem = sheetNameProblem(book, name, sheet);
  if (problem) invalid(problem);
  const { sheets, stale } = mapFormulas(
    book.sheets,
    (formula) => (formula.includes('!') ? renameRefs(formula, old, name) : formula),
    // A change of case alone resolves nothing new.
    name.toLowerCase() === old.toLowerCase() ? () => false : names(name),
  );
  sheets[sheet] = { ...sheets[sheet]!, name };
  return reworked({ ...book, sheets }, stale);
}

export function deleteSheet(book: Workbook, sheet: number): Workbook {
  const { name } = sheetAt(book, sheet);
  if (book.sheets.length === 1) invalid('A spreadsheet needs at least one sheet');
  const rest = book.sheets.filter((_, i) => i !== sheet);
  if (rest.every((other) => other.hidden)) rest[0] = { ...rest[0]!, hidden: false };
  const { sheets, stale } = mapFormulas(
    rest,
    (formula) => (formula.includes('!') ? renameRefs(formula, name, undefined) : formula),
    names(name),
  );
  return reworked({ ...book, sheets }, stale);
}

export function moveSheet(book: Workbook, from: number, to: number): Workbook {
  const moving = sheetAt(book, from);
  sheetAt(book, to);
  if (from === to) return book;
  const sheets = book.sheets.filter((_, i) => i !== from);
  sheets.splice(to, 0, moving);
  return { ...book, sheets };
}

export function setColWidth(
  book: Workbook,
  sheet: number,
  col: number,
  width: number | undefined,
): Workbook {
  const old = sheetAt(book, sheet);
  checkPosition(0, col);
  const colWidths = { ...old.colWidths };
  if (width === undefined) delete colWidths[col];
  else colWidths[col] = Math.round(width);
  const sheets = [...book.sheets];
  sheets[sheet] = { ...old, colWidths };
  return carry(book, { ...book, sheets });
}

export const emptyWorkbook = (): Workbook => ({ sheets: [newSheet('Sheet1')] });
