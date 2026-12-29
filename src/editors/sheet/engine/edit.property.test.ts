// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  addSheet,
  clearRange,
  deleteCols,
  deleteRows,
  emptyWorkbook,
  eachCell,
  fill,
  getCell,
  insertCols,
  insertRows,
  pasteCells,
  recalc,
  renameSheet,
  setCell,
  type Workbook,
} from '.';

// Random edits on random sheets, checked against a dense model that shares no code with the
// engine: its own formulas as data, its own reference moving and its own evaluator.

interface Pos {
  r: number;
  c: number;
  absR: boolean;
  absC: boolean;
}
/** `sheet` undefined: the formula's own. */
type Term =
  | { k: 'num'; n: number }
  | { k: 'gone'; sum?: boolean }
  | { k: 'ref'; sheet?: number; at: Pos }
  | { k: 'sum'; sheet?: number; a: Pos; b: Pos };
type Input = { text: string } | { num: number } | { terms: Term[] };
type Grid = (Input | undefined)[][];
interface Model {
  names: string[];
  grids: Grid[];
}

const NAMES = ['Sheet1', 'Data', 'Q1 2026', "It's", 'Zed'];
const MAX = 1_048_576;

let seed = 1;
const random = (below: number) => {
  seed = (seed * 48271) % 2147483647;
  return seed % below;
};
const chance = (percent: number) => random(100) < percent;

const column = (c: number) =>
  c < 26
    ? String.fromCharCode(65 + c)
    : String.fromCharCode(64 + Math.floor(c / 26), 65 + (c % 26));
const point = ({ r, c, absR, absC }: Pos) =>
  `${absC ? '$' : ''}${column(c)}${absR ? '$' : ''}${r + 1}`;
const quoted = (name: string) =>
  /^[A-Za-z]+\d*$/.test(name) && !/^[A-Za-z]{1,3}\d+$/.test(name)
    ? name
    : `'${name.replaceAll("'", "''")}'`;

function print(terms: Term[], names: string[]) {
  const prefix = (sheet?: number) => (sheet === undefined ? '' : `${quoted(names[sheet]!)}!`);
  return terms
    .map((term) => {
      if (term.k === 'num') return String(term.n);
      if (term.k === 'gone') return term.sum ? 'SUM(#REF!)' : '#REF!';
      if (term.k === 'ref') return prefix(term.sheet) + point(term.at);
      return `SUM(${prefix(term.sheet)}${point(term.a)}:${point(term.b)})`;
    })
    .join('+');
}

const inputText = (input: Input | undefined, names: string[]) =>
  !input
    ? ''
    : 'text' in input
      ? input.text
      : 'num' in input
        ? String(input.num)
        : `=${print(input.terms, names)}`;

class Failure {
  readonly code: string;
  constructor(code: string) {
    this.code = code;
  }
}

type Result = number | string | Failure;

/** The value of every filled cell, from scratch. */
function evaluate({ grids }: Model) {
  const id = (s: number, r: number, c: number) => `${s}!${r},${c}`;
  const cellAt = (s: number, r: number, c: number) => grids[s]![r]?.[c];
  const reads = (s: number, terms: Term[]) => {
    const out: [number, number, number][] = [];
    for (const term of terms) {
      if (term.k === 'num' || term.k === 'gone') continue;
      const sheet = term.sheet ?? s;
      const [a, b] = term.k === 'ref' ? [term.at, term.at] : [term.a, term.b];
      for (let r = Math.min(a.r, b.r); r <= Math.max(a.r, b.r); r++) {
        for (let c = Math.min(a.c, b.c); c <= Math.max(a.c, b.c); c++) {
          if (cellAt(sheet, r, c)) out.push([sheet, r, c]);
        }
      }
    }
    return out;
  };
  /** Whether the formula reads itself, however indirectly. */
  const circular = (s: number, r: number, c: number) => {
    const target = id(s, r, c);
    const seen = new Set<string>();
    const queue: [number, number, number][] = [[s, r, c]];
    for (let i = 0; i < queue.length; i++) {
      const [sheet, row, col] = queue[i]!;
      const input = cellAt(sheet, row, col)!;
      if (!('terms' in input)) continue;
      for (const next of reads(sheet, input.terms)) {
        const key = id(...next);
        if (key === target) return true;
        if (!seen.has(key)) {
          seen.add(key);
          queue.push(next);
        }
      }
    }
    return false;
  };

  const memo = new Map<string, Result>();
  const value = (s: number, r: number, c: number): Result => {
    const input = cellAt(s, r, c);
    if (!input) return 0;
    if ('num' in input) return input.num;
    if ('text' in input) return input.text;
    const key = id(s, r, c);
    let result = memo.get(key);
    if (result !== undefined) return result;
    result = circular(s, r, c) ? new Failure('#CIRC!') : formula(s, input.terms);
    memo.set(key, result);
    return result;
  };
  const operand = (s: number, term: Term): number | string => {
    if (term.k === 'num') return term.n;
    if (term.k === 'gone') throw new Failure('#REF!');
    const sheet = term.sheet ?? s;
    if (term.k === 'ref') {
      const found = value(sheet, term.at.r, term.at.c);
      if (found instanceof Failure) throw found;
      return found;
    }
    let total = 0;
    for (const [sh, r, c] of reads(s, [term])) {
      const found = value(sh, r, c);
      if (found instanceof Failure) throw found;
      if (typeof found === 'number') total += found;
    }
    return total;
  };
  const number = (v: number | string) => {
    if (typeof v === 'string') throw new Failure('#VALUE!');
    return v;
  };
  const formula = (s: number, terms: Term[]): Result => {
    try {
      let total = operand(s, terms[0]!);
      for (const term of terms.slice(1)) {
        // As a spreadsheet does: the left side must be a number before the right is looked at.
        total = number(total) + number(operand(s, term));
      }
      return total;
    } catch (thrown) {
      if (thrown instanceof Failure) return thrown;
      throw thrown;
    }
  };
  return value;
}

/** Rows or columns inserted (`count > 0`) or deleted, the way Excel moves references. */
function movedTerm(term: Term, axis: 'r' | 'c', at: number, count: number): Term {
  if (term.k === 'num' || term.k === 'gone') return term;
  const end = at - count;
  if (term.k === 'ref') {
    const n = term.at[axis];
    if (count < 0 && n >= at && n < end) return { k: 'gone' };
    return n >= at ? { ...term, at: { ...term.at, [axis]: n + count } } : term;
  }
  // The cells of the span that survive, at their new places.
  const low = Math.min(term.a[axis], term.b[axis]);
  const high = Math.max(term.a[axis], term.b[axis]);
  let first: number;
  let last: number;
  if (count > 0) {
    first = low >= at ? low + count : low;
    last = high >= at ? high + count : high;
  } else {
    const kept = [];
    for (let n = low; n <= high; n++) {
      if (n < at) kept.push(n);
      else if (n >= end) kept.push(n + count);
    }
    if (!kept.length) return { k: 'gone', sum: true };
    first = kept[0]!;
    last = kept.at(-1)!;
  }
  const [a, b] = term.a[axis] <= term.b[axis] ? [first, last] : [last, first];
  return { ...term, a: { ...term.a, [axis]: a }, b: { ...term.b, [axis]: b } };
}

/** A copied formula: the parts without `$` move along. */
function shifted(terms: Term[], rows: number, cols: number): Term[] {
  const move = (p: Pos): Pos | null => {
    const r = p.absR ? p.r : p.r + rows;
    const c = p.absC ? p.c : p.c + cols;
    return r < 0 || c < 0 || r >= MAX ? null : { ...p, r, c };
  };
  return terms.map((term) => {
    if (term.k === 'num' || term.k === 'gone') return term;
    if (term.k === 'ref') {
      const at = move(term.at);
      return at ? { ...term, at } : { k: 'gone' };
    }
    const a = move(term.a);
    const b = move(term.b);
    return a && b ? { ...term, a, b } : { k: 'gone', sum: true };
  });
}

const SIZE = 7;

function randomPos(): Pos {
  return { r: random(SIZE), c: random(SIZE - 1), absR: chance(20), absC: chance(20) };
}

function randomInput(sheets: number): Input | undefined {
  const kind = random(100);
  if (kind < 12) return undefined;
  if (kind < 30) return { num: random(10) };
  if (kind < 36) return { text: 'x' };
  const terms = Array.from({ length: 1 + random(3) }, (): Term => {
    const sheet = chance(20) ? random(sheets) : undefined;
    const what = random(10);
    if (what === 0) return { k: 'num', n: random(5) };
    if (what < 7) return { k: 'ref', sheet, at: randomPos() };
    const a = randomPos();
    const b = { ...randomPos(), r: Math.min(a.r + random(3), SIZE - 1) };
    b.c = Math.min(a.c + random(2), SIZE - 1);
    return { k: 'sum', sheet, a, b };
  });
  return { terms };
}

const get = (grid: Grid, r: number, c: number) => grid[r]?.[c];
function put(grid: Grid, r: number, c: number, input: Input | undefined) {
  if (input) (grid[r] ??= [])[c] = input;
  else if (grid[r]) delete grid[r]![c];
}

function filled(grid: Grid) {
  const out: [number, number, Input][] = [];
  grid.forEach((line, r) => line?.forEach((input, c) => input && out.push([r, c, input])));
  return out;
}

function check(book: Workbook, model: Model, trail: string[]) {
  const value = evaluate(model);
  const context = () => `seed trail:\n${trail.join('\n')}`;
  expect(
    book.sheets.map((sheet) => sheet.name),
    context(),
  ).toEqual(model.names);
  model.grids.forEach((grid, s) => {
    const seen: string[] = [];
    eachCell(book.sheets[s]!, (_, row, col) => void seen.push(`${row},${col}`));
    const wanted = filled(grid).map(([r, c]) => `${r},${c}`);
    expect(seen.sort(), context()).toEqual(wanted.sort());
    for (const [r, c, input] of filled(grid)) {
      const cell = getCell(book.sheets[s]!, r, c)!;
      const where = `${model.names[s]} ${column(c)}${r + 1}\n${context()}`;
      if ('terms' in input) expect(cell.formula, where).toBe(print(input.terms, model.names));
      const expected = value(s, r, c);
      const actual = cell.error ?? cell.value;
      expect(actual, where).toBe(expected instanceof Failure ? expected.code : expected);
    }
  });
  // What was recalculated bit by bit is what calculating everything gives.
  const full = recalc(book);
  book.sheets.forEach((sheet, s) => {
    eachCell(sheet, (cell, row, col) => {
      expect(getCell(full.sheets[s]!, row, col), context()).toEqual(cell);
    });
  });
}

function edit(book: Workbook, model: Model, trail: string[]): Workbook {
  const s = random(model.grids.length);
  const grid = model.grids[s]!;
  const kind = random(100);
  if (kind < 45) {
    const [r, c] = [random(SIZE), random(SIZE)];
    const input = randomInput(model.grids.length);
    const text = inputText(input, model.names);
    trail.push(`setCell ${s} ${column(c)}${r + 1} ${JSON.stringify(text)}`);
    put(grid, r, c, input);
    return setCell(book, s, r, c, text);
  }
  if (kind < 50) {
    const [r, c] = [random(SIZE), random(SIZE)];
    const range = { r0: r, c0: c, r1: r + random(3), c1: c + random(3) };
    trail.push(`clearRange ${s} ${JSON.stringify(range)}`);
    for (let row = range.r0; row <= range.r1; row++) {
      for (let col = range.c0; col <= range.c1; col++) put(grid, row, col, undefined);
    }
    return clearRange(book, s, range);
  }
  if (kind < 70) {
    const axis = chance(60) ? 'r' : 'c';
    const insert = chance(50);
    const at = random(SIZE);
    const count = 1 + random(2);
    trail.push(`${insert ? 'insert' : 'delete'} ${axis} ${s} at ${at} x${count}`);
    model.grids.forEach((each, i) => {
      for (const [, , input] of filled(each)) {
        if (!('terms' in input)) continue;
        input.terms = input.terms.map((term) =>
          term.k !== 'num' && term.k !== 'gone' && (term.sheet ?? i) === s
            ? movedTerm(term, axis, at, insert ? count : -count)
            : term,
        );
      }
    });
    const next: Grid = [];
    for (const [r, c, input] of filled(grid)) {
      const n = axis === 'r' ? r : c;
      if (!insert && n >= at && n < at + count) continue;
      const to = n < at ? n : n + (insert ? count : -count);
      put(next, axis === 'r' ? to : r, axis === 'c' ? to : c, input);
    }
    model.grids[s] = next;
    const run =
      axis === 'r' ? (insert ? insertRows : deleteRows) : insert ? insertCols : deleteCols;
    return run(book, s, at, count);
  }
  if (kind < 76) {
    const free = NAMES.filter((name) => !model.names.includes(name));
    const name = free[random(free.length)]!;
    trail.push(`rename ${s} ${name}`);
    model.names[s] = name;
    return renameSheet(book, s, name);
  }
  if (kind < 90) {
    // Drag a block down or to the right. Only formulas and texts: numbers make series.
    const down = chance(50);
    const [r, c] = [random(SIZE - 2), random(SIZE - 2)];
    const length = 1 + random(2);
    const source = { r0: r, c0: c, r1: down ? r + length - 1 : r, c1: down ? c : c + length - 1 };
    const target = { ...source };
    if (down) target.r1 += 1 + random(3);
    else target.c1 += 1 + random(3);
    const cells = Array.from({ length }, (_, i) => get(grid, down ? r + i : r, down ? c : c + i));
    if (cells.every((input) => input && 'num' in input)) return book;
    trail.push(`fill ${s} ${JSON.stringify(source)} -> ${JSON.stringify(target)}`);
    for (let i = length; i <= (down ? target.r1 - r : target.c1 - c); i++) {
      const origin = cells[i % length];
      const delta = i - (i % length);
      const copy =
        origin && 'terms' in origin
          ? { terms: shifted(origin.terms, down ? delta : 0, down ? 0 : delta) }
          : origin && { ...origin };
      put(grid, down ? r + i : r, down ? c : c + i, copy);
    }
    return fill(book, s, source, target);
  }
  // Paste a few copied formulas somewhere else.
  const from = { row: random(SIZE - 1), col: random(SIZE - 1) };
  const at = { row: random(SIZE - 1), col: random(SIZE - 1) };
  const block = [0, 1].map((dr) => [0, 1].map((dc) => get(grid, from.row + dr, from.col + dc)));
  const texts = block.map((line) => line.map((input) => inputText(input, model.names)));
  trail.push(`paste ${s} ${JSON.stringify(from)} -> ${JSON.stringify(at)}`);
  block.forEach((line, dr) => {
    line.forEach((input, dc) => {
      const copy =
        input && 'terms' in input
          ? { terms: shifted(input.terms, at.row - from.row, at.col - from.col) }
          : input && { ...input };
      put(grid, at.row + dr, at.col + dc, copy);
    });
  });
  return pasteCells(book, s, at, texts, from);
}

describe('random edits', () => {
  it.each(Array.from({ length: 60 }, (_, i) => i + 1))(
    'match the dense model (seed %i)',
    (start) => {
      seed = start * 7919;
      let book = addSheet(emptyWorkbook(), 'Data');
      const model: Model = { names: ['Sheet1', 'Data'], grids: [[], []] };
      const trail: string[] = [`seed ${start}`];
      for (let step = 0; step < 25; step++) {
        const s = random(2);
        const [r, c] = [random(SIZE), random(SIZE - 1)];
        const input = randomInput(2);
        put(model.grids[s]!, r, c, input);
        book = setCell(book, s, r, c, inputText(input, model.names));
      }
      check(book, model, trail);
      const versions: [Workbook, Model][] = [];
      for (let step = 0; step < 40; step++) {
        book = edit(book, model, trail);
        check(book, model, trail);
        if (step % 10 === 0) versions.push([book, structuredClone(model)]);
      }
      // An earlier workbook, as undo brings it back, still calculates.
      for (const [old, was] of versions) {
        check(old, was, ['undo']);
        const [r, c] = [random(SIZE), random(SIZE)];
        put(was.grids[0]!, r, c, { num: 7 });
        check(setCell(old, 0, r, c, '7'), was, ['edit after undo']);
      }
    },
    30_000,
  );
});
