import { dateParts, LOCALE, numberText, serialOf, textGeneral, textValue } from './format';
import { formatNumberCode, formatTextCode, roundDigits } from './numfmt';
import type { Node } from './parse';
import type { Range } from './types';

export type Value = string | number | boolean | null;

/** A formula's error value, thrown until something catches it. */
export class CellError {
  readonly code: string;

  constructor(code: string) {
    this.code = code;
  }
}

/** What a cell shows whose result depends on where its reader is. No formula can catch it. */
export const UNKNOWN = '#LOCALE!';

/** Thrown where the answer depends on the reader's locale: guessing would give a wrong one. */
export class CannotEvaluate {}

export interface Area extends Range {
  sheet: number;
}

/** A cell that holds something, at its place inside an area. */
export interface Held {
  row: number;
  col: number;
  value: Value | CellError;
}

/** The cells of an area, and what was worked out about them, for one recalculation. */
export interface View {
  cells: Held[];
  memo: Map<string, unknown>;
}

/** Sum and count of the numbers from the top of a column area down. */
export interface Running {
  /** Snapped to zero step by step, as `SUM` is. */
  sum: number;
  plain: number;
  count: number;
}

/** What the evaluator gives a function. */
export interface Context {
  date1904: boolean;
  /** One value. Throws the error a node evaluates to. */
  value(node: Node): Value;
  /** The cells a node stands for, when it is a reference. */
  ref(node: Node): Area | undefined;
  /** The cells of an area that hold something, row by row. */
  each(area: Area, visit: (value: Value | CellError, row: number, col: number) => void): void;
  /** The value at an offset into an area. Throws its error. */
  at(area: Area, row: number, col: number): Value;
  /** The size of an area, leaving out what lies past the last cell of its sheet. */
  used(area: Area): { rows: number; cols: number };
  /** `each` as a list, remembered. */
  view(area: Area): View;
  /** For a tall area of one column: a total that the next, taller one carries on from. */
  running(area: Area): Running | undefined;
}

interface Fn {
  min: number;
  max: number;
  /** Which arguments may be a range of several cells. */
  ranges?: (i: number) => boolean;
  volatile?: boolean;
  run(context: Context, args: Node[]): Value | Area;
}

const fail = (code: string): never => {
  throw new CellError(code);
};
const invalid = () => fail('#VALUE!');
const notFound = () => fail('#N/A');
const cannot = (): never => {
  throw new CannotEvaluate();
};

export function toNumber(value: Value, date1904 = false): number {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string') return value ? 1 : 0;
  const number = textValue(value, date1904);
  return number === LOCALE ? cannot() : (number ?? invalid());
}

export const toText = (value: Value): string =>
  value === null
    ? ''
    : typeof value === 'number'
      ? numberText(value)
      : typeof value === 'boolean'
        ? String(value).toUpperCase()
        : value;

function toBoolean(value: Value): boolean {
  if (typeof value !== 'string') return !!value;
  const word = value.toUpperCase();
  return word === 'TRUE' || (word === 'FALSE' ? false : invalid());
}

export const checkNumber = (n: number) => (Number.isFinite(n) ? n : fail('#NUM!'));

const round15 = (n: number) => Number(n.toPrecision(15));

/** Equal when they agree to the 15 digits a spreadsheet keeps. */
function compareNumbers(a: number, b: number): number {
  const difference = a - b;
  // Rounding is slow, and only close numbers can round to the same.
  if (difference === 0 || Math.abs(difference) > Math.abs(a) * 1e-14) return difference;
  return round15(a) === round15(b) ? 0 : difference;
}

/** The same order on every device: a fixed locale, ignoring case. */
const collator = new Intl.Collator('en', { sensitivity: 'accent' });
/** As Windows sorts words: hyphens and apostrophes only settle ties. */
const unmarked = (text: string) => text.replace(/['-]/g, '');

/** `ß` and `ss` are one in Excel. */
const folded = (text: string) => text.toLowerCase().replaceAll('ß', 'ss');

function compareText(a: string, b: string): number {
  const [x, y] = [folded(a), folded(b)];
  if (x === y) return 0;
  return (
    collator.compare(unmarked(x), unmarked(y)) ||
    // Alike but for hyphens and apostrophes: the one with more of them comes after.
    x.length - y.length ||
    collator.compare(x, y) ||
    (x < y ? -1 : 1)
  );
}

const rank = (value: Value) => (typeof value === 'number' ? 0 : typeof value === 'string' ? 1 : 2);

/** Numbers come before text and text before booleans; an empty cell takes the other's kind. */
export function compare(a: Value, b: Value): number {
  const empty = (other: Value) =>
    typeof other === 'string' ? '' : typeof other === 'boolean' ? false : 0;
  a ??= empty(b);
  b ??= empty(a);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (typeof a === 'number') return compareNumbers(a, b as number);
  if (typeof a === 'boolean') return Number(a) - Number(b);
  return compareText(a, b as string);
}

export function power(base: number, exponent: number): number {
  if (base === 0 && exponent === 0) fail('#NUM!');
  if (base === 0 && exponent < 0) fail('#DIV/0!');
  // An odd root of a negative number: (-8)^(1/3) is -2.
  if (base < 0 && !Number.isInteger(exponent)) {
    const root = Math.round(1 / exponent);
    if (root % 2 && Math.abs(1 / exponent - root) < 1e-12) return -(Math.abs(base) ** exponent);
  }
  // A small base whose power vanishes is divided by.
  if (exponent < 0 && base ** -exponent === 0) fail('#DIV/0!');
  return checkNumber(base ** exponent);
}

/** `*`, `?` and `~` as in criteria. No regular expression: a pattern cannot hang it. */
export function wildcard(pattern: string): (text: string) => boolean {
  const parts: { char: string; any?: boolean; one?: boolean }[] = [];
  const chars = [...pattern.toUpperCase()];
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i]!;
    // `~` makes the next character stand for itself; at the very end it is nothing.
    if (char === '~') {
      if (i + 1 < chars.length) parts.push({ char: chars[++i]! });
    } else parts.push({ char, any: char === '*', one: char === '?' });
  }
  return (text) => {
    const value = [...text.toUpperCase()];
    let t = 0;
    let p = 0;
    let star = -1;
    let resume = 0;
    while (t < value.length) {
      const part = parts[p];
      if (part?.any) {
        star = p++;
        resume = t;
      } else if (part && (part.one || part.char === value[t])) {
        p++;
        t++;
      } else if (star >= 0) {
        p = star + 1;
        t = ++resume;
      } else return false;
    }
    while (parts[p]?.any) p++;
    return p === parts.length;
  };
}

/** The number a cell holds, or that its text stands for wherever it is read. */
function numberIn(value: Value | CellError, date1904: boolean): number | undefined {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string') return;
  const number = textValue(value, date1904);
  return number === LOCALE ? undefined : number;
}

/** One key for all cells that a criterion without comparison or wildcard finds equal. */
function criteriaKey(value: Value | CellError, date1904: boolean): string | undefined {
  if (value instanceof CellError) return `e${value.code}`;
  if (value === null) return;
  if (typeof value === 'boolean') return `b${value}`;
  const number = numberIn(value, date1904);
  return number === undefined ? `s${String(value).toUpperCase()}` : `n${round15(number)}`;
}

interface Criterion {
  test(value: Value | CellError): boolean;
  /** Set when `test` is exactly "has this key". */
  key?: string;
}

const ERROR_CODE = /^#(NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A)$/i;

/** A `COUNTIF` criterion such as `>=5`, `<>` or `ab*`. */
function criterion(wanted: Value | CellError, date1904: boolean): Criterion {
  const keyed = (key: string): Criterion => ({
    key,
    test: (value) => criteriaKey(value, date1904) === key,
  });
  if (wanted instanceof CellError) return keyed(`e${wanted.code}`);
  if (typeof wanted !== 'string') return keyed(criteriaKey(wanted ?? 0, date1904)!);

  const [, op = '', operand = ''] = /^(<=|>=|<>|=|<|>)?(.*)$/s.exec(wanted)!;
  const parsed = textValue(operand, date1904);
  if (parsed === LOCALE) return cannot();
  const word = operand.toUpperCase();
  const boolean = word === 'TRUE' ? true : word === 'FALSE' ? false : undefined;
  const error = ERROR_CODE.test(operand) ? word : undefined;

  if (op === '' || op === '=') {
    if (operand === '') return { test: (value) => value === null || (!op && value === '') };
    if (error) return keyed(`e${error}`);
    if (parsed !== undefined) return keyed(`n${round15(parsed)}`);
    if (boolean !== undefined) return keyed(`b${boolean}`);
    // Without a wildcard, `~` is an ordinary character.
    if (!/[*?]/.test(operand) && !operand.endsWith('~')) return keyed(`s${word}`);
    const matches = wildcard(operand);
    return { test: (value) => typeof value === 'string' && matches(value) };
  }
  if (op === '<>') {
    // Only a number is equal to a number here, never a text that reads like it.
    if (parsed !== undefined) {
      return {
        test: (value) => !(typeof value === 'number' && compareNumbers(value, parsed) === 0),
      };
    }
    const equal = criterion(`=${operand}`, date1904);
    return { test: (value) => !equal.test(value) };
  }
  return {
    test(value) {
      let order: number;
      if (operand === '' || error) return false;
      if (parsed !== undefined) {
        if (typeof value !== 'number') return false;
        order = compareNumbers(value, parsed);
      } else if (boolean !== undefined) {
        if (typeof value !== 'boolean') return false;
        order = Number(value) - Number(boolean);
      } else if (typeof value === 'string') order = compareText(value, operand);
      else return false;
      return op === '<'
        ? order < 0
        : op === '>'
          ? order > 0
          : op === '<='
            ? order <= 0
            : order >= 0;
    },
  };
}

/** A node's value, or the error it gives. */
function attempt(context: Context, node: Node): Value | CellError {
  try {
    return context.value(node);
  } catch (error) {
    if (error instanceof CellError) return error;
    throw error;
  }
}

const area = (context: Context, node: Node): Area => context.ref(node) ?? invalid();
const number = (context: Context, node: Node) => toNumber(context.value(node), context.date1904);
const text = (context: Context, node: Node) => toText(context.value(node));
const optional = (context: Context, node: Node | undefined, fallback: number) =>
  node ? number(context, node) : fallback;

/** `SUM`'s rule: in a reference only numbers count; typed straight in, anything is converted. */
function numbers(context: Context, args: Node[]): number[] {
  const list: number[] = [];
  for (const arg of args) {
    const ref = context.ref(arg);
    if (!ref) list.push(number(context, arg));
    else {
      context.each(ref, (value) => {
        if (value instanceof CellError) throw value;
        if (typeof value === 'number') list.push(value);
      });
    }
  }
  return list;
}

/** Each step of a total snaps to zero as a single `+` does, as in Excel. */
export function addUp(total: number, n: number): number {
  const sum = total + n;
  return Math.abs(sum) < 1e-15 * Math.max(Math.abs(total), Math.abs(n)) ? 0 : sum;
}

/** `SUM` snaps what cancels out to zero; `SUMIF` and `AVERAGE` do not, as in Excel. */
const sum = (list: number[]) => list.reduce(addUp, 0);
const plainSum = (list: number[]) => list.reduce((total, n) => total + n, 0);
const average = (list: number[]) => (list.length ? plainSum(list) / list.length : fail('#DIV/0!'));
const extreme = (list: number[], pick: (a: number, b: number) => number) =>
  list.length ? list.reduce((a, b) => pick(a, b)) : 0;

/** The running total for `SUM(A$1:A9)` and the like, when that is the only argument. */
function runningOf(context: Context, args: Node[]): Running | undefined {
  if (args.length !== 1) return;
  const ref = context.ref(args[0]!);
  return ref && context.running(ref);
}

function logicals(context: Context, args: Node[]): boolean[] {
  const list: boolean[] = [];
  for (const arg of args) {
    const ref = context.ref(arg);
    if (!ref) {
      const value = context.value(arg);
      // A text that is neither TRUE nor FALSE is passed over.
      if (typeof value !== 'string' || /^(true|false)$/i.test(value)) list.push(toBoolean(value));
    } else {
      context.each(ref, (value) => {
        if (value instanceof CellError) throw value;
        if (typeof value !== 'string' && value !== null) list.push(!!value);
      });
    }
  }
  return list.length ? list : invalid();
}

function count(context: Context, args: Node[], all: boolean): number {
  let found = 0;
  for (const arg of args) {
    // A left out argument counts.
    if (arg.type === 'empty') {
      found++;
      continue;
    }
    let ref: Area | undefined;
    try {
      ref = context.ref(arg);
    } catch (error) {
      if (!(error instanceof CellError)) throw error;
      if (all) found++;
      continue;
    }
    if (ref) {
      context.each(ref, (value) => {
        if (all || typeof value === 'number') found++;
      });
      continue;
    }
    const value = attempt(context, arg);
    if (all) found++;
    else if (typeof value === 'number' || typeof value === 'boolean') found++;
    else if (typeof value === 'string') {
      const parsed = textValue(value, context.date1904);
      if (parsed === LOCALE) cannot();
      if (parsed !== undefined) found++;
    }
  }
  return found;
}

/** The cells of a view by criteria key. */
function byKey(view: View, date1904: boolean): Map<string, Held[]> {
  let index = view.memo.get('criteria') as Map<string, Held[]> | undefined;
  if (!index) {
    index = new Map();
    for (const held of view.cells) {
      const key = criteriaKey(held.value, date1904)!;
      const list = index.get(key);
      if (list) list.push(held);
      else index.set(key, [held]);
    }
    view.memo.set('criteria', index);
  }
  return index;
}

/** The cells of `range` that a criterion with a key finds, row by row. */
const found = (context: Context, range: Area, key: string): Held[] =>
  byKey(context.view(range), context.date1904).get(key) ?? [];

const criterionOf = (context: Context, node: Node) =>
  criterion(attempt(context, node), context.date1904);

function countIf(context: Context, args: Node[]): number {
  const range = area(context, args[0]!);
  const { test, key } = criterionOf(context, args[1]!);
  if (key !== undefined) return found(context, range, key).length;
  let matched = 0;
  const { cells } = context.view(range);
  for (const { value } of cells) if (test(value)) matched++;
  const size = (range.r1 - range.r0 + 1) * (range.c1 - range.c0 + 1);
  return test(null) ? matched + size - cells.length : matched;
}

/** The numbers that `SUMIF` and `AVERAGEIF` work on. */
function numbersIf(context: Context, args: Node[]): number[] {
  const range = area(context, args[0]!);
  const { test, key } = criterionOf(context, args[1]!);
  const from = args[2] ? area(context, args[2]) : range;
  // The summed cells take their shape from the tested ones.
  const summed = {
    ...from,
    r1: from.r0 + range.r1 - range.r0,
    c1: from.c0 + range.c1 - range.c0,
  };
  const list: number[] = [];
  const add = (value: Value | CellError) => {
    if (value instanceof CellError) throw value;
    if (typeof value === 'number') list.push(value);
  };
  if (key !== undefined) {
    for (const { row, col } of found(context, range, key)) {
      add(quiet(context, summed, row - range.r0, col - range.c0));
    }
    return list;
  }
  context.each(summed, (value, row, col) => {
    if (typeof value !== 'number' && !(value instanceof CellError)) return;
    if (test(quiet(context, range, row - summed.r0, col - summed.c0))) add(value);
  });
  return list;
}

/** A cell's value or error, at an offset into an area. */
function quiet(context: Context, range: Area, row: number, col: number): Value | CellError {
  try {
    return context.at(range, row, col);
  } catch (error) {
    if (error instanceof CellError) return error;
    throw error;
  }
}

/** The values of one type in a row or column, with their places in it, in order. */
interface Line {
  places: number[];
  values: Value[];
  /** The first place of each value, built when first looked up. */
  first?: Map<Value, number>;
}

const lookupKey = (value: Value) =>
  typeof value === 'number'
    ? round15(value)
    : typeof value === 'string'
      ? value.toLowerCase()
      : value;

function lineOf(context: Context, vector: Area, type: string): Line {
  const view = context.view(vector);
  let line = view.memo.get(type) as Line | undefined;
  if (!line) {
    line = { places: [], values: [] };
    const across = vector.r0 === vector.r1;
    for (const { row, col, value } of view.cells) {
      if (typeof value !== type) continue;
      line.places.push(across ? col - vector.c0 : row - vector.r0);
      line.values.push(value as Value);
    }
    view.memo.set(type, line);
  }
  return line;
}

/** The index of the first entry at or after `place`. */
function from(places: number[], place: number): number {
  let low = 0;
  for (let high = places.length; low < high;) {
    const mid = (low + high) >> 1;
    if (places[mid]! < place) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * The place of `wanted` in a row or column: exact (`mode` 0), or as Excel finds it in sorted
 * ones, whether or not they are sorted: a binary search for 1 and a walk for -1.
 */
function search(context: Context, wanted: Value, vector: Area, mode: number): number {
  // An empty value is looked for as 0.
  wanted ??= 0;
  const line = lineOf(context, vector, typeof wanted);
  const { places, values } = line;
  if (mode === 0) {
    if (typeof wanted === 'string' && /[*?~]/.test(wanted)) {
      const matches = wildcard(wanted);
      const at = values.findIndex((value) => matches(value as string));
      return at < 0 ? notFound() : places[at]!;
    }
    if (!line.first) {
      line.first = new Map();
      for (let i = values.length - 1; i >= 0; i--) {
        line.first.set(lookupKey(values[i]!), places[i]!);
      }
    }
    return line.first.get(lookupKey(wanted)) ?? notFound();
  }
  if (mode < 0) {
    let best: number | undefined;
    for (let i = 0; i < values.length; i++) {
      const order = compare(values[i]!, wanted);
      if (order < 0) break;
      best = places[i];
      if (order === 0) break;
    }
    return best ?? notFound();
  }
  let low = 0;
  let high = vector.r0 === vector.r1 ? vector.c1 - vector.c0 : vector.r1 - vector.r0;
  let best: number | undefined;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    // Cells of another kind are stepped over.
    let i = from(places, mid);
    if (i === places.length || places[i]! > high) {
      high = mid - 1;
      continue;
    }
    const order = compare(values[i]!, wanted);
    if (order === 0) {
      // The last of a run of equal values.
      while (places[i + 1] === places[i]! + 1 && compare(values[i + 1]!, wanted) === 0) i++;
      return places[i]!;
    }
    if (order < 0) {
      best = places[i];
      low = places[i]! + 1;
    } else high = mid - 1;
  }
  return best ?? notFound();
}

function lookup(context: Context, args: Node[], across: boolean): Value {
  const wanted = context.value(args[0]!);
  const table = area(context, args[1]!);
  const index = Math.floor(number(context, args[2]!));
  const approximate = args[3] ? toBoolean(context.value(args[3])) : true;
  const width = across ? table.r1 - table.r0 + 1 : table.c1 - table.c0 + 1;
  if (index < 1) invalid();
  if (index > width) fail('#REF!');
  const vector = across ? { ...table, r1: table.r0 } : { ...table, c1: table.c0 };
  const at = search(context, wanted, vector, approximate ? 1 : 0);
  return context.at(table, across ? index - 1 : at, across ? at : index - 1);
}

/** `mode` as in `roundDigits`. */
function roundTo(value: number, digits: number, mode: -1 | 0 | 1): number {
  const places = Math.trunc(digits);
  // Past what a number can hold, there is nothing left to round off.
  if (places > 400) return value;
  const rounded = Number(`${roundDigits(value, Math.max(places, -400), mode)}e${-places}`);
  return checkNumber(value < 0 ? -rounded : rounded) || 0;
}

const rounding = (mode: -1 | 0 | 1): Fn => ({
  min: 2,
  max: 2,
  run: (context, [a, b]) => roundTo(number(context, a!), number(context, b!), mode),
});

const math = (run: (n: number) => number): Fn => ({
  min: 1,
  max: 1,
  run: (context, [a]) => checkNumber(run(number(context, a!))),
});

const textual = (run: (s: string) => Value): Fn => ({
  min: 1,
  max: 1,
  run: (context, [a]) => run(text(context, a!)),
});

const test = (run: (value: Value | CellError) => boolean): Fn => ({
  min: 1,
  max: 1,
  run: (context, [a]) => run(attempt(context, a!)),
});

const datePart = (part: 'y' | 'm' | 'd'): Fn => ({
  min: 1,
  max: 1,
  run(context, [a]) {
    const serial = number(context, a!);
    return dateParts(serial, context.date1904)?.[part] ?? fail('#NUM!');
  },
});

const now = (context: Context, time: boolean) => {
  const date = new Date();
  const serial = serialOf(
    date.getFullYear(),
    date.getMonth() + 1,
    date.getDate(),
    context.date1904,
  );
  const seconds = date.getHours() * 3600 + date.getMinutes() * 60 + date.getSeconds();
  return time ? serial + seconds / 86400 : serial;
};

const every = () => true;
const aggregate = (run: (list: number[]) => number): Fn => ({
  min: 1,
  max: 255,
  ranges: every,
  run: (context, args) => checkNumber(run(numbers(context, args))),
});

const total = (of: (running: Running) => number, run: (list: number[]) => number): Fn => ({
  min: 1,
  max: 255,
  ranges: every,
  run(context, args) {
    const running = runningOf(context, args);
    return checkNumber(running ? of(running) : run(numbers(context, args)));
  },
});

/**
 * As Excel counts, in UTF-16 units. Half of a character shows there as `\ufffd`, which is what it
 * is here: it could not be saved.
 */
const length = (context: Context, node: Node | undefined, fallback: number) =>
  Math.floor(optional(context, node, fallback));

/** Letter by letter, as spreadsheets change case: `ß` has no capital that is one letter. */
const upper = (source: string) =>
  Array.from(source, (char) => {
    const next = char.toUpperCase();
    return next.length === char.length ? next : char;
  }).join('');
const lower = (source: string) => {
  // Whole, so that a sigma at the end of a word takes its final form.
  const all = source.toLowerCase();
  if (all.length === source.length) return all;
  return Array.from(source, (char) =>
    String.fromCodePoint(char.toLowerCase().codePointAt(0)!),
  ).join('');
};

/** A text a formula builds cannot outgrow a cell. */
const fits = (result: string) => (result.length <= 32_767 ? result : invalid());

export const FUNCTIONS: Record<string, Fn> = {
  SUM: total((running) => running.sum, sum),
  AVERAGE: total(({ plain, count }) => (count ? plain / count : fail('#DIV/0!')), average),
  MIN: aggregate((list) => extreme(list, Math.min)),
  MAX: aggregate((list) => extreme(list, Math.max)),
  PRODUCT: {
    min: 1,
    max: 255,
    ranges: every,
    run(context, args) {
      // Left out arguments are not factors.
      const list = numbers(
        context,
        args.filter((arg) => arg.type !== 'empty'),
      );
      return checkNumber(list.length ? list.reduce((a, b) => a * b) : 0);
    },
  },
  COUNT: { min: 1, max: 255, ranges: every, run: (c, args) => count(c, args, false) },
  COUNTA: { min: 1, max: 255, ranges: every, run: (c, args) => count(c, args, true) },
  COUNTBLANK: {
    min: 1,
    max: 1,
    ranges: every,
    run(context, [a]) {
      const range = area(context, a!);
      let filled = 0;
      context.each(range, (value) => {
        if (value !== '') filled++;
      });
      return (range.r1 - range.r0 + 1) * (range.c1 - range.c0 + 1) - filled;
    },
  },
  IF: {
    min: 2,
    max: 3,
    run(context, [test, then, otherwise]) {
      const met = toBoolean(context.value(test!));
      const branch = met ? then : otherwise;
      return branch ? context.value(branch) : met;
    },
  },
  IFERROR: {
    min: 2,
    max: 2,
    run(context, [a, b]) {
      const value = attempt(context, a!);
      return value instanceof CellError ? context.value(b!) : value;
    },
  },
  IFNA: {
    min: 2,
    max: 2,
    run(context, [a, b]) {
      const value = attempt(context, a!);
      if (!(value instanceof CellError)) return value;
      if (value.code !== '#N/A') throw value;
      return context.value(b!);
    },
  },
  AND: { min: 1, max: 255, ranges: every, run: (c, args) => logicals(c, args).every(Boolean) },
  OR: { min: 1, max: 255, ranges: every, run: (c, args) => logicals(c, args).some(Boolean) },
  NOT: { min: 1, max: 1, run: (context, [a]) => !toBoolean(context.value(a!)) },
  ROUND: rounding(0),
  ROUNDUP: rounding(1),
  ROUNDDOWN: rounding(-1),
  INT: math((n) => Math.floor(round15(n))),
  ABS: math(Math.abs),
  SQRT: math(Math.sqrt),
  POWER: {
    min: 2,
    max: 2,
    run: (context, [a, b]) => power(number(context, a!), number(context, b!)),
  },
  MOD: {
    min: 2,
    max: 2,
    run(context, [a, b]) {
      const n = number(context, a!);
      const by = number(context, b!);
      if (by === 0) fail('#DIV/0!');
      // Excel gives up where the quotient has too many digits to leave a remainder.
      if (Math.abs(n / by) >= 2 ** 40) fail('#NUM!');
      // The exact remainder, with the divisor's sign.
      const rest = n % by;
      if (!rest || rest < 0 === by < 0) return rest;
      // Where adding the divisor rounds to the divisor itself, Excel says 0.
      return rest + by === by ? 0 : rest + by;
    },
  },
  SUMIF: { min: 2, max: 3, ranges: (i) => i !== 1, run: (c, args) => plainSum(numbersIf(c, args)) },
  AVERAGEIF: {
    min: 2,
    max: 3,
    ranges: (i) => i !== 1,
    run: (c, args) => average(numbersIf(c, args)),
  },
  COUNTIF: { min: 2, max: 2, ranges: (i) => i === 0, run: countIf },
  SUMPRODUCT: {
    min: 1,
    max: 255,
    ranges: every,
    run(context, args) {
      const factors = args.map((arg) => context.ref(arg) ?? context.value(arg));
      const isArea = (factor: Area | Value): factor is Area =>
        factor !== null && typeof factor === 'object';
      const shape = (factor: Area | Value) =>
        isArea(factor) ? `${factor.r1 - factor.r0 + 1}x${factor.c1 - factor.c0 + 1}` : '1x1';
      if (factors.some((factor) => shape(factor) !== shape(factors[0]!))) invalid();
      const factor = (value: Value) => (typeof value === 'number' ? value : 0);
      // Only cells that exist are looked at: a product with an empty one is 0.
      let smallest: { range: Area; cells: View['cells'] } | undefined;
      for (const range of factors.filter(isArea)) {
        const { cells } = context.view(range);
        for (const { value } of cells) if (value instanceof CellError) throw value;
        if (!smallest || cells.length < smallest.cells.length) smallest = { range, cells };
      }
      // Offsets into the areas, from the one with the fewest cells.
      const places = smallest
        ? smallest.cells.map(({ row, col }) => [row - smallest.range.r0, col - smallest.range.c0])
        : [[0, 0]];
      let total = 0;
      for (const [row, col] of places) {
        let product = 1;
        for (const each of factors) {
          product *= factor(isArea(each) ? context.at(each, row!, col!) : each);
        }
        total += product;
      }
      return checkNumber(total);
    },
  },
  VLOOKUP: { min: 3, max: 4, ranges: (i) => i === 1, run: (c, args) => lookup(c, args, false) },
  HLOOKUP: { min: 3, max: 4, ranges: (i) => i === 1, run: (c, args) => lookup(c, args, true) },
  INDEX: {
    min: 2,
    max: 3,
    ranges: (i) => i === 0,
    run(context, [source, first, second]) {
      const range = area(context, source!);
      const height = range.r1 - range.r0 + 1;
      const width = range.c1 - range.c0 + 1;
      let row = Math.floor(number(context, first!));
      let col = Math.floor(optional(context, second, 0));
      // With one row, a lone position counts along it; a table needs both.
      if (!second && height === 1) [row, col] = [1, row];
      else if (!second && width > 1) fail('#REF!');
      if (row < 0 || col < 0) invalid();
      if (row > height || col > width) fail('#REF!');
      return {
        sheet: range.sheet,
        r0: range.r0 + (row ? row - 1 : 0),
        r1: row ? range.r0 + row - 1 : range.r1,
        c0: range.c0 + (col ? col - 1 : 0),
        c1: col ? range.c0 + col - 1 : range.c1,
      };
    },
  },
  MATCH: {
    min: 2,
    max: 3,
    ranges: (i) => i === 1,
    run(context, [a, b, c]) {
      const wanted = context.value(a!);
      const range = area(context, b!);
      if (range.r0 !== range.r1 && range.c0 !== range.c1) notFound();
      const mode = Math.sign(optional(context, c, 1));
      return search(context, wanted, range, mode) + 1;
    },
  },
  CONCATENATE: {
    min: 1,
    max: 255,
    run: (context, args) => fits(args.map((arg) => text(context, arg)).join('')),
  },
  CONCAT: {
    min: 1,
    max: 255,
    ranges: every,
    run(context, args) {
      let result = '';
      for (const arg of args) {
        const ref = context.ref(arg);
        if (!ref) result += text(context, arg);
        else {
          context.each(ref, (value) => {
            if (value instanceof CellError) throw value;
            result = fits(result + toText(value));
          });
        }
      }
      return fits(result);
    },
  },
  TEXTJOIN: {
    min: 3,
    max: 255,
    ranges: (i) => i >= 2,
    run(context, [a, b, ...rest]) {
      const delimiter = text(context, a!);
      const skipEmpty = toBoolean(context.value(b!));
      const parts: string[] = [];
      let length = 0;
      const add = (part: string) => {
        if (skipEmpty && part === '') return;
        length += part.length + delimiter.length;
        if (length - delimiter.length > 32_767) invalid();
        parts.push(part);
      };
      for (const arg of rest) {
        const ref = context.ref(arg);
        if (!ref) add(text(context, arg));
        else if (skipEmpty || !delimiter) {
          context.each(ref, (value) => {
            if (value instanceof CellError) throw value;
            add(toText(value));
          });
        } else {
          const { rows, cols } = context.used(ref);
          // As many delimiters as cells cannot fit, so that there is no need to walk them.
          if (rows * cols > 32_768) invalid();
          for (let row = 0; row < rows; row++) {
            for (let col = 0; col < cols; col++) add(toText(context.at(ref, row, col)));
          }
        }
      }
      return parts.join(delimiter);
    },
  },
  LEFT: {
    min: 1,
    max: 2,
    run(context, [a, b]) {
      const source = text(context, a!);
      const size = length(context, b, 1);
      // These two keep a surrogate pair together, as Excel does; `MID` counts UTF-16 units.
      return size < 0 ? invalid() : Array.from(source).slice(0, size).join('');
    },
  },
  RIGHT: {
    min: 1,
    max: 2,
    run(context, [a, b]) {
      const source = text(context, a!);
      const size = length(context, b, 1);
      if (size < 0) return invalid();
      const characters = Array.from(source);
      return characters.slice(Math.max(characters.length - size, 0)).join('');
    },
  },
  MID: {
    min: 3,
    max: 3,
    run(context, [a, b, c]) {
      const source = text(context, a!);
      const start = length(context, b, 1);
      const size = length(context, c, 0);
      if (start < 1 || start >= 2 ** 31 || size < 0) invalid();
      // Half a pair is never put into a file.
      return source.slice(start - 1, start - 1 + size).replace(/\p{Surrogate}/gu, '\ufffd');
    },
  },
  LEN: textual((s) => s.length),
  TRIM: textual((s) => s.replace(/ +/g, ' ').replace(/^ | $/g, '')),
  UPPER: textual(upper),
  LOWER: textual(lower),
  TEXT: {
    min: 2,
    max: 2,
    run(context, [a, b]) {
      const value = context.value(a!);
      const format = text(context, b!);
      // A boolean takes a format's part for text.
      if (typeof value === 'boolean') return fits(formatTextCode(format, toText(value)));
      let n: number;
      if (typeof value === 'string') {
        const parsed = textValue(value, context.date1904);
        if (parsed === LOCALE) return cannot();
        if (parsed === undefined) return fits(formatTextCode(format, value));
        n = parsed;
      } else n = value ?? 0;
      const shown = /^general$/i.test(format)
        ? textGeneral(n)
        : formatNumberCode(format, n, context.date1904, textGeneral);
      return fits(shown ?? invalid());
    },
  },
  VALUE: {
    min: 1,
    max: 1,
    run(context, [a]) {
      const value = context.value(a!);
      return typeof value === 'boolean' ? invalid() : toNumber(value, context.date1904);
    },
  },
  TODAY: { min: 0, max: 0, volatile: true, run: (context) => now(context, false) },
  NOW: { min: 0, max: 0, volatile: true, run: (context) => now(context, true) },
  DATE: {
    min: 3,
    max: 3,
    run(context, args) {
      const given = args.map((arg) => Math.floor(number(context, arg)));
      const month = given[1]!;
      let year = given[0]!;
      let day = given[2]!;
      if (year >= 0 && year < 1900) year += 1900;
      if (year < 0 || year > 9999 || Math.abs(month) > 32_767) fail('#NUM!');
      day = Math.max(Math.min(day, 32_767), -32_768);
      // The first of the month, then days on from it: 1900 keeps its 29 February.
      const first = serialOf(year, month, 1, context.date1904);
      const serial = first + day - 1;
      const before = first < serialOf(1900, 1, 1, context.date1904);
      return !before && dateParts(serial, context.date1904) ? serial : fail('#NUM!');
    },
  },
  YEAR: datePart('y'),
  MONTH: datePart('m'),
  DAY: datePart('d'),
  ISBLANK: test((value) => value === null),
  ISNUMBER: test((value) => typeof value === 'number'),
  ISTEXT: test((value) => typeof value === 'string'),
  ISERROR: test((value) => value instanceof CellError),
};
