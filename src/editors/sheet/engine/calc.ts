import { cellsIn, draft, eachCell, getCell, type Draft } from './cells';
import {
  addUp,
  CannotEvaluate,
  CellError,
  checkNumber,
  compare,
  FUNCTIONS,
  power,
  toNumber,
  toText,
  UNKNOWN,
  type Area,
  type Context,
  type Running,
  type Value,
  type View,
} from './functions';
import { compile, type Compiled, type Node } from './parse';
import { FormulaError } from './refs';
import { MAX_COLS, MAX_ROWS, type Cell, type Workbook } from './types';

// Recalculation. A graph of which formula reads what finds the ones to redo after an edit;
// Tarjan's walk, without recursion, puts them in order and finds the circles.

/** A cell as one number: sheet, row and column. */
const STRIDE = MAX_ROWS * MAX_COLS;
const idOf = (sheet: number, row: number, col: number) => sheet * STRIDE + row * MAX_COLS + col;
const sheetOf = (id: number) => Math.floor(id / STRIDE);
const rowOf = (id: number) => Math.floor((id % STRIDE) / MAX_COLS);
const colOf = (id: number) => id % MAX_COLS;

/** A range wider than this is checked one by one and not indexed by column. */
const WIDE = 64;

/** Sheet names to indexes, ignoring case. */
const sheetIndex = (book: Workbook) =>
  new Map(book.sheets.map((sheet, i) => [sheet.name.toLowerCase(), i]));

interface Formula {
  compiled: Compiled | FormulaError;
  areas: Area[];
}

interface Watched {
  area: Area;
  users: Set<number>;
}

/** The ranges over one column, searchable for those that hold a row. */
interface Tree {
  items: Watched[];
  /** The greatest `r1` below each node; -1 once a range has been found. */
  max: Int32Array;
  leaves: number;
}

function buildTree(items: Watched[]): Tree {
  items.sort((a, b) => a.area.r0 - b.area.r0);
  let leaves = 1;
  while (leaves < items.length) leaves *= 2;
  const max = new Int32Array(2 * leaves).fill(-1);
  items.forEach((item, i) => (max[leaves + i] = item.area.r1));
  for (let i = leaves - 1; i > 0; i--) max[i] = Math.max(max[2 * i]!, max[2 * i + 1]!);
  return { items, max, leaves };
}

function setLeaf({ max, leaves }: Tree, i: number, value: number) {
  let node = leaves + i;
  max[node] = value;
  while ((node >>= 1)) max[node] = Math.max(max[2 * node]!, max[2 * node + 1]!);
}

/** Visits, and takes out, every range that holds `row`: each is reported once. */
function stab(tree: Tree, row: number, found: number[], visit: (item: Watched) => void) {
  let end = 0;
  for (let high = tree.items.length; end < high;) {
    const mid = (end + high) >> 1;
    if (tree.items[mid]!.area.r0 <= row) end = mid + 1;
    else high = mid;
  }
  const walk = (node: number, low: number, size: number) => {
    if (low >= end || tree.max[node]! < row) return;
    if (size === 1) {
      found.push(low);
      setLeaf(tree, low, -1);
      visit(tree.items[low]!);
      return;
    }
    walk(2 * node, low, size / 2);
    walk(2 * node + 1, low + size / 2, size / 2);
  };
  walk(1, 0, tree.leaves);
}

class Graph {
  /** Changes with every change, so that older workbooks stop trusting this graph. */
  stamp = 0;
  readonly formulas = new Map<number, Formula>();
  private volatile = new Set<number>();
  /** A cell's one reader, or a set of them: most cells have one. */
  private singles = new Map<number, number | Set<number>>();
  private ranges = new Map<string, Watched>();
  private columns = new Map<number, { keys: Set<string>; tree?: Tree }>();
  private wide = new Set<string>();
  private sheets: Map<string, number>;

  constructor(book: Workbook) {
    this.sheets = sheetIndex(book);
    book.sheets.forEach((sheet, s) => {
      eachCell(sheet, (cell, row, col) => {
        if (cell.formula !== undefined) this.set(idOf(s, row, col), cell);
      });
    });
  }

  /** Records what the cell at `id` now reads. */
  set(id: number, cell: Cell | undefined) {
    const old = this.formulas.get(id);
    if (old) {
      this.formulas.delete(id);
      this.volatile.delete(id);
      for (const area of old.areas) this.watch(area, id, false);
      this.stamp++;
    }
    if (cell?.formula === undefined || cell.unsupported) return;
    this.stamp++;
    let compiled: Formula['compiled'];
    try {
      compiled = compile(cell.formula);
    } catch (error) {
      if (!(error instanceof FormulaError)) throw error;
      compiled = error;
    }
    const areas: Area[] = [];
    if (!(compiled instanceof FormulaError)) {
      if (compiled.volatile) this.volatile.add(id);
      for (const { sheet, range } of compiled.refs) {
        const index = sheet === undefined ? sheetOf(id) : this.sheets.get(sheet.toLowerCase());
        if (index !== undefined) areas.push({ sheet: index, ...range });
      }
    }
    this.formulas.set(id, { compiled, areas });
    for (const area of areas) this.watch(area, id, true);
  }

  private watch(area: Area, id: number, add: boolean) {
    const { sheet, r0, c0, r1, c1 } = area;
    if (r0 === r1 && c0 === c1) {
      const cell = idOf(sheet, r0, c0);
      const users = this.singles.get(cell);
      if (add) {
        if (users === undefined) this.singles.set(cell, id);
        else if (typeof users !== 'number') users.add(id);
        else if (users !== id) this.singles.set(cell, new Set([users, id]));
      } else if (users === id || (typeof users === 'object' && users.delete(id) && !users.size)) {
        this.singles.delete(cell);
      }
      return;
    }
    const key = `${sheet},${r0},${c0},${r1},${c1}`;
    const watched = this.ranges.get(key);
    if (add) {
      if (watched) return void watched.users.add(id);
      this.ranges.set(key, { area, users: new Set([id]) });
    } else {
      if (!watched?.users.delete(id) || watched.users.size) return;
      this.ranges.delete(key);
    }
    if (c1 - c0 >= WIDE) return void (add ? this.wide.add(key) : this.wide.delete(key));
    for (let col = c0; col <= c1; col++) {
      let column = this.columns.get(sheet * MAX_COLS + col);
      if (!column) this.columns.set(sheet * MAX_COLS + col, (column = { keys: new Set() }));
      if (add) column.keys.add(key);
      else column.keys.delete(key);
      column.tree = undefined;
    }
  }

  /** The formulas that depend, however indirectly, on the changed cells. */
  affected(changed: number[]): Set<number> {
    const dirty = new Set<number>();
    const queue: number[] = [];
    const add = (id: number) => {
      if (dirty.has(id)) return;
      dirty.add(id);
      queue.push(id);
    };
    for (const id of changed) {
      if (this.formulas.has(id)) add(id);
      else queue.push(id);
    }
    this.volatile.forEach(add);

    const taken = new Map<Tree, number[]>();
    const seen = new Set<Watched>();
    const trigger = (watched: Watched) => {
      if (seen.has(watched)) return;
      seen.add(watched);
      watched.users.forEach(add);
    };
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i]!;
      const [sheet, row, col] = [sheetOf(id), rowOf(id), colOf(id)];
      const readers = this.singles.get(id);
      if (typeof readers === 'number') add(readers);
      else readers?.forEach(add);
      const column = this.columns.get(sheet * MAX_COLS + col);
      if (column?.keys.size) {
        column.tree ??= buildTree([...column.keys].map((key) => this.ranges.get(key)!));
        let found = taken.get(column.tree);
        if (!found) taken.set(column.tree, (found = []));
        stab(column.tree, row, found, trigger);
      }
      for (const key of this.wide) {
        const watched = this.ranges.get(key)!;
        const { area } = watched;
        const inside =
          area.sheet === sheet &&
          row >= area.r0 &&
          row <= area.r1 &&
          col >= area.c0 &&
          col <= area.c1;
        if (inside) trigger(watched);
      }
    }
    for (const [tree, found] of taken) {
      for (const i of found) setLeaf(tree, i, tree.items[i]!.area.r1);
    }
    return dirty;
  }
}

/** The dirty formulas each formula reads, found one at a time. */
function precedents(graph: Graph, dirty: Set<number>, done: (id: number) => boolean) {
  // Sorted rows of the dirty formulas in each column, and the columns of each sheet.
  const rows = new Map<number, number[]>();
  const columns = new Map<number, number[]>();
  for (const id of dirty) {
    const key = sheetOf(id) * MAX_COLS + colOf(id);
    let list = rows.get(key);
    if (!list) {
      rows.set(key, (list = []));
      let cols = columns.get(sheetOf(id));
      if (!cols) columns.set(sheetOf(id), (cols = []));
      cols.push(colOf(id));
    }
    list.push(rowOf(id));
  }
  for (const list of rows.values()) list.sort((a, b) => a - b);

  // A finished formula changes nothing for the walk. Each column remembers where the finished
  // ones lead, so that long ranges of formulas are not walked again for every reader.
  const skips = new Map<number[], Int32Array>();
  const unfinished = (list: number[], from: number, sheet: number, col: number) => {
    let skip = skips.get(list);
    if (!skip) {
      skip = Int32Array.from(list, (_, i) => i);
      skips.set(list, skip);
    }
    let at = from;
    while (at < list.length) {
      if (skip[at] !== at) at = skip[at]!;
      else if (done(idOf(sheet, list[at]!, col))) skip[at] = ++at;
      else break;
    }
    for (let i = from; i < at;) {
      const next = skip[i]!;
      skip[i] = at;
      i = next === i ? i + 1 : next;
    }
    return at;
  };

  return function* (id: number): Generator<number> {
    for (const { sheet, r0, c0, r1, c1 } of graph.formulas.get(id)!.areas) {
      if (r0 === r1 && c0 === c1) {
        const cell = idOf(sheet, r0, c0);
        if (dirty.has(cell)) yield cell;
        continue;
      }
      const cols = columns.get(sheet) ?? [];
      const narrow = c1 - c0 < cols.length;
      const count = narrow ? c1 - c0 + 1 : cols.length;
      for (let i = 0; i < count; i++) {
        const col = narrow ? c0 + i : cols[i]!;
        if (col < c0 || col > c1) continue;
        const list = rows.get(sheet * MAX_COLS + col);
        if (!list) continue;
        let at = 0;
        for (let high = list.length; at < high;) {
          const mid = (at + high) >> 1;
          if (list[mid]! < r0) at = mid + 1;
          else high = mid;
        }
        for (
          at = unfinished(list, at, sheet, col);
          at < list.length && list[at]! <= r1;
          at = unfinished(list, at + 1, sheet, col)
        ) {
          yield idOf(sheet, list[at]!, col);
        }
      }
    }
  };
}

interface Visit {
  id: number;
  index: number;
  low: number;
  open: boolean;
  reads: Generator<number>;
  self?: boolean;
}

/** Calls `visit` for every group of formulas after all it reads (Tarjan, without recursion). */
function inOrder(
  graph: Graph,
  dirty: Set<number>,
  visit: (group: number[], circular: boolean) => void,
) {
  const seen = new Map<number, Visit>();
  const reads = precedents(graph, dirty, (id) => seen.get(id)?.open === false);
  const stack: Visit[] = [];
  const path: Visit[] = [];
  const enter = (id: number) => {
    const node = { id, index: seen.size, low: seen.size, open: true, reads: reads(id) };
    seen.set(id, node);
    stack.push(node);
    path.push(node);
  };
  for (const start of dirty) {
    if (seen.has(start)) continue;
    enter(start);
    while (path.length) {
      const node: Visit = path[path.length - 1]!;
      const next = node.reads.next();
      if (!next.done) {
        const other = seen.get(next.value);
        if (!other) enter(next.value);
        else if (other.open) {
          node.low = Math.min(node.low, other.index);
          if (other === node) node.self = true;
        }
        continue;
      }
      path.pop();
      const parent = path[path.length - 1];
      if (parent) parent.low = Math.min(parent.low, node.low);
      if (node.low !== node.index) continue;
      const group: number[] = [];
      let member: Visit;
      do {
        member = stack.pop()!;
        member.open = false;
        group.push(member.id);
      } while (member !== node);
      visit(group, group.length > 1 || !!node.self);
    }
  }
}

/** Caches of one recalculation can be turned off, to check them against doing without. */
export const tuning = { caches: true };

/** A column area from this tall on keeps a total that the next one carries on from. */
const RUNNING_FROM = 32;

interface Total {
  /** The rows with numbers, and the totals up to each, snapped as `SUM` does and not. */
  rows: number[];
  sums: number[];
  plain: number[];
  /** The last row taken in. */
  upto: number;
  errorRow: number;
  error: string;
}

/**
 * What one recalculation remembers of the cells it has read. A range is only read once all
 * its formulas are done, so nothing remembered changes before the recalculation ends.
 */
interface Memory {
  views: Map<string, View>;
  totals: Map<string, Total>;
}

/** A cell whose result depends on the reader's locale passes that on to all that read it. */
function held(cell: Cell): Value | CellError {
  if (cell.error === UNKNOWN) throw new CannotEvaluate();
  return cell.error ? new CellError(cell.error) : cell.value;
}

function contextOf(book: Workbook, sheets: Map<string, number>, host: number, memory: Memory) {
  const cellValue = (cell: Cell | undefined): Value => {
    if (!cell) return null;
    const value = held(cell);
    if (value instanceof CellError) throw value;
    return value;
  };

  function evaluate(node: Node): Value | Area {
    switch (node.type) {
      case 'literal':
        return node.value;
      case 'empty':
        return null;
      case 'error':
        throw new CellError(node.code);
      case 'ref': {
        const sheet = node.sheet === undefined ? host : sheets.get(node.sheet.toLowerCase());
        if (sheet === undefined) throw new CellError('#REF!');
        return { sheet, ...node.range };
      }
      case 'unary':
        if (node.op === '+') return value(node.arg);
        return node.op === '-' ? -number(node.arg) : number(node.arg) / 100;
      case 'binary':
        return binary(node);
      case 'call':
        return FUNCTIONS[node.name]!.run(context, node.args);
    }
  }

  function value(node: Node): Value {
    const result = evaluate(node);
    if (result === null || typeof result !== 'object') return result;
    if (result.r0 !== result.r1 || result.c0 !== result.c1) throw new CellError('#VALUE!');
    return context.at(result, 0, 0);
  }

  const number = (node: Node) => toNumber(value(node), context.date1904);

  function binary({ op, left, right, last }: Node & { type: 'binary' }): Value {
    if (op === '+' || op === '-' || op === '*' || op === '/' || op === '^') {
      // Each side is made a number before the next is looked at, errors and all.
      const x = number(left);
      const y = number(right);
      if (op === '*') return checkNumber(x * y);
      if (op === '^') return power(x, y);
      if (op === '/') {
        if (y === 0) throw new CellError('#DIV/0!');
        return checkNumber(x / y);
      }
      const other = op === '+' ? y : -y;
      // 0.1 + 0.2 - 0.3 is zero in a spreadsheet, when that is all the formula does.
      return checkNumber(last ? addUp(x, other) : x + other);
    }
    const a = value(left);
    const b = value(right);
    switch (op) {
      case '=':
        return compare(a, b) === 0;
      case '<>':
        return compare(a, b) !== 0;
      case '<':
        return compare(a, b) < 0;
      case '>':
        return compare(a, b) > 0;
      case '<=':
        return compare(a, b) <= 0;
      case '>=':
        return compare(a, b) >= 0;
    }
    const text = toText(a) + toText(b);
    if (text.length > 32_767) throw new CellError('#VALUE!');
    return text;
  }

  const context: Context = {
    date1904: !!book.date1904,
    value,
    ref(node) {
      if (node.type === 'ref' || (node.type === 'call' && node.name === 'INDEX')) {
        return evaluate(node) as Area;
      }
    },
    each(area, visit) {
      cellsIn(book.sheets[area.sheet]!, area, (cell, row, col) => {
        const value = held(cell);
        if (value !== null) visit(value, row, col);
      });
    },
    at: (area, row, col) =>
      cellValue(getCell(book.sheets[area.sheet]!, area.r0 + row, area.c0 + col)),
    used(area) {
      const sheet = book.sheets[area.sheet]!;
      return {
        rows: Math.max(Math.min(area.r1 + 1, sheet.rows) - area.r0, 0),
        cols: Math.max(Math.min(area.c1 + 1, sheet.cols) - area.c0, 0),
      };
    },
    view(area) {
      const key = `${area.sheet},${area.r0},${area.c0},${area.r1},${area.c1}`;
      let view = memory.views.get(key);
      if (!view) {
        view = { cells: [], memo: new Map() };
        const { cells } = view;
        context.each(area, (value, row, col) => cells.push({ row, col, value }));
        if (tuning.caches) memory.views.set(key, view);
      }
      return view;
    },
    running(area): Running | undefined {
      const { sheet, r0, c0, r1, c1 } = area;
      if (!tuning.caches || c0 !== c1 || r1 - r0 < RUNNING_FROM) return;
      const key = `${sheet},${c0},${r0}`;
      let total = memory.totals.get(key);
      if (!total) {
        total = { rows: [], sums: [], plain: [], upto: r0 - 1, errorRow: Infinity, error: '' };
        memory.totals.set(key, total);
      }
      if (r1 > total.upto) {
        const { rows, sums, plain } = total;
        context.each({ ...area, r0: total.upto + 1 }, (value, row) => {
          if (value instanceof CellError) {
            if (total.errorRow === Infinity) [total.errorRow, total.error] = [row, value.code];
          } else if (typeof value === 'number') {
            rows.push(row);
            sums.push(addUp(sums[sums.length - 1] ?? 0, value));
            plain.push((plain[plain.length - 1] ?? 0) + value);
          }
        });
        total.upto = r1;
      }
      if (total.errorRow <= r1) throw new CellError(total.error);
      let count = 0;
      for (let high = total.rows.length; count < high;) {
        const mid = (count + high) >> 1;
        if (total.rows[mid]! <= r1) count = mid + 1;
        else high = mid;
      }
      return { sum: total.sums[count - 1] ?? 0, plain: total.plain[count - 1] ?? 0, count };
    },
  };
  return value;
}

/** Whether a file's result and ours are the same, but for the last digits. */
function agrees(file: Cell, value: Value, error: string | undefined): boolean {
  if (file.error !== error) return false;
  if (error) return true;
  if (typeof file.value !== 'number' || typeof value !== 'number') return file.value === value;
  const scale = Math.max(Math.abs(file.value), Math.abs(value));
  return Math.abs(file.value - value) <= 1e-13 * scale;
}

/**
 * What a workbook's values are: none yet (an edit), a file's cached results to check against
 * (`check`), or cached results known to be stale, to be replaced (`replace`).
 */
export type Cached = 'check' | 'replace';

/** Calculates the dirty formulas of a draft, writing the cells whose result changes. */
function calculate(target: Draft, graph: Graph, dirty: Set<number>, cached?: Cached) {
  const { book } = target;
  const sheets = sheetIndex(book);
  const memory: Memory = { views: new Map(), totals: new Map() };
  const contexts = book.sheets.map((_, i) => contextOf(book, sheets, i, memory));
  // Results of `TODAY` and of what reads it are not the file's to decide.
  const changing = cached === 'check' ? graph.affected([]) : new Set<number>();

  inOrder(graph, dirty, (group, circular) => {
    for (const id of group) {
      const [s, row, col] = [sheetOf(id), rowOf(id), colOf(id)];
      const cell = getCell(book.sheets[s]!, row, col)!;
      const { compiled } = graph.formulas.get(id)!;
      const hasResult = !!cell.error || cell.value !== null;
      let value: Value = null;
      let error: string | undefined;
      let unknown = false;
      try {
        if (compiled instanceof FormulaError) error = compiled.code;
        else if (circular) error = '#CIRC!';
        else value = contexts[s]!(compiled.node) ?? 0;
      } catch (thrown) {
        if (thrown instanceof CannotEvaluate) {
          unknown = true;
          error = UNKNOWN;
        } else if (thrown instanceof CellError) error = thrown.code;
        else throw thrown;
      }
      // A file's own result is better than ours wherever we cannot, or do not, agree with it.
      const checked = cached === 'check' && !changing.has(id);
      const keep =
        cached &&
        (compiled instanceof FormulaError ||
          (hasResult &&
            (unknown || (checked ? !agrees(cell, value, error) : error === '#VALUE!'))));
      if (keep) {
        target.set(s, row, col, { ...cell, unsupported: true });
        continue;
      }
      if (cell.value === value && cell.error === error) continue;
      const next: Cell = { ...cell, value };
      if (error) next.error = error;
      else delete next.error;
      target.set(s, row, col, next);
    }
  });
}

const graphs = new WeakMap<Workbook, { graph: Graph; stamp: number }>();

const remember = (book: Workbook, graph: Graph) => graphs.set(book, { graph, stamp: graph.stamp });

/**
 * Recalculates every formula. With `cached`, the values in the workbook are a file's, and
 * formulas that cannot be evaluated to the same are marked and keep theirs.
 */
export function recalc(book: Workbook, cached?: Cached): Workbook {
  const graph = new Graph(book);
  const target = draft(book);
  calculate(target, graph, new Set(graph.formulas.keys()), cached);
  // What was marked has left the graph.
  if (!cached) remember(target.book, graph);
  return target.book;
}

export type Place = [sheet: number, row: number, col: number];

/**
 * For a workbook whose cells have moved: recalculates the formulas at `changed`, whose
 * results may differ, and what depends on them.
 */
export function rework(book: Workbook, changed: Place[]): Workbook {
  const graph = new Graph(book);
  const target = draft(book);
  const ids = changed.map(([sheet, row, col]) => idOf(sheet, row, col));
  calculate(target, graph, graph.affected(ids));
  remember(target.book, graph);
  return target.book;
}

/** For an edit that changes nothing that is calculated: the next one need not start over. */
export function carry(from: Workbook, to: Workbook): Workbook {
  const known = graphs.get(from);
  if (known) graphs.set(to, known);
  return to;
}

export type Change = [row: number, col: number, cell: Cell | undefined];

/** Writes cells of one sheet and recalculates what depends on them. */
export function apply(book: Workbook, sheet: number, changes: Change[]): Workbook {
  if (!changes.length) return book;
  const known = graphs.get(book);
  const graph = known && known.stamp === known.graph.stamp ? known.graph : new Graph(book);
  // Stays true until a formula changes, which keeps undo cheap.
  remember(book, graph);
  const target = draft(book);
  const changed: number[] = [];
  for (const [row, col, cell] of changes) {
    const old = getCell(target.book.sheets[sheet]!, row, col);
    target.set(sheet, row, col, cell);
    const id = idOf(sheet, row, col);
    if (old?.formula !== undefined || cell?.formula !== undefined) graph.set(id, cell);
    changed.push(id);
  }
  calculate(target, graph, graph.affected(changed));
  remember(target.book, graph);
  return target.book;
}
