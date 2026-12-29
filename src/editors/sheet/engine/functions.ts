import { dateParts, formatNumber, generalNumber, parseNumber, serialOf } from './format';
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

export interface Area extends Range {
  sheet: number;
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

export function toNumber(value: Value): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return parseNumber(value) ?? invalid();
  return value ? 1 : 0;
}

export const toText = (value: Value): string =>
  value === null
    ? ''
    : typeof value === 'number'
      ? generalNumber(value)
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
  const [x, y] = [a.toUpperCase(), (b as string).toUpperCase()];
  return x === y ? 0 : x < y ? -1 : 1;
}

export function power(base: number, exponent: number): number {
  if (base === 0 && exponent === 0) fail('#NUM!');
  if (base === 0 && exponent < 0) fail('#DIV/0!');
  return checkNumber(base ** exponent);
}

/** `*`, `?` and `~` as in criteria. No regular expression: a pattern cannot hang it. */
export function wildcard(pattern: string): (text: string) => boolean {
  const parts: { char: string; any?: boolean; one?: boolean }[] = [];
  const chars = [...pattern.toUpperCase()];
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i]!;
    if (char === '~' && '*?~'.includes(chars[i + 1] ?? ' ')) parts.push({ char: chars[++i]! });
    else parts.push({ char, any: char === '*', one: char === '?' });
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

/** The number a cell holds, or that its text stands for. */
const numberIn = (value: Value | CellError) =>
  typeof value === 'number' ? value : typeof value === 'string' ? parseNumber(value) : undefined;

/** A `COUNTIF` criterion such as `>=5`, `<>` or `ab*`. */
function criterion(wanted: Value): (value: Value | CellError) => boolean {
  if (typeof wanted !== 'string') {
    const target = wanted ?? 0;
    if (typeof target !== 'number') return (value) => value === target;
    return (value) => {
      const n = numberIn(value);
      return n !== undefined && compareNumbers(n, target) === 0;
    };
  }
  const [, op = '', operand = ''] = /^(<=|>=|<>|=|<|>)?(.*)$/s.exec(wanted)!;
  const number = parseNumber(operand);
  const word = operand.toUpperCase();
  const boolean = word === 'TRUE' ? true : word === 'FALSE' ? false : undefined;
  const matches = wildcard(operand);
  const equal = (value: Value | CellError) => {
    if (operand === '') return value === null || (!op && value === '');
    if (value instanceof CellError || value === null) return false;
    if (number !== undefined) return numberIn(value) === number;
    if (boolean !== undefined) return value === boolean;
    return typeof value === 'string' && matches(value);
  };
  if (op === '' || op === '=') return equal;
  if (op === '<>') return (value) => !equal(value);
  return (value) => {
    let order: number;
    if (number !== undefined && typeof value === 'number') order = compareNumbers(value, number);
    else if (number === undefined && typeof value === 'string') order = compare(value, operand);
    else return false;
    return op === '<' ? order < 0 : op === '>' ? order > 0 : op === '<=' ? order <= 0 : order >= 0;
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
const number = (context: Context, node: Node) => toNumber(context.value(node));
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

const sum = (list: number[]) => list.reduce((total, n) => total + n, 0);
const average = (list: number[]) => (list.length ? sum(list) / list.length : fail('#DIV/0!'));
const extreme = (list: number[], pick: (a: number, b: number) => number) =>
  list.length ? list.reduce((a, b) => pick(a, b)) : 0;

function logicals(context: Context, args: Node[]): boolean[] {
  const list: boolean[] = [];
  for (const arg of args) {
    const ref = context.ref(arg);
    if (!ref) list.push(toBoolean(context.value(arg)));
    else {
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
    const ref = context.ref(arg);
    if (ref) {
      context.each(ref, (value) => {
        if (all || typeof value === 'number') found++;
      });
      continue;
    }
    if (arg.type === 'empty') continue;
    const value = attempt(context, arg);
    if (all || (!(value instanceof CellError) && parseNumber(String(value)) !== undefined)) found++;
    else if (typeof value === 'boolean') found++;
  }
  return found;
}

function countIf(context: Context, args: Node[]): number {
  const range = area(context, args[0]!);
  const matches = criterion(context.value(args[1]!));
  let found = 0;
  let filled = 0;
  context.each(range, (value) => {
    filled++;
    if (matches(value)) found++;
  });
  const size = (range.r1 - range.r0 + 1) * (range.c1 - range.c0 + 1);
  return matches(null) ? found + size - filled : found;
}

/** The numbers that `SUMIF` and `AVERAGEIF` work on. */
function numbersIf(context: Context, args: Node[]): number[] {
  const range = area(context, args[0]!);
  const matches = criterion(context.value(args[1]!));
  const from = args[2] ? area(context, args[2]) : range;
  // The summed cells take their shape from the tested ones.
  const summed = {
    ...from,
    r1: from.r0 + range.r1 - range.r0,
    c1: from.c0 + range.c1 - range.c0,
  };
  const list: number[] = [];
  context.each(summed, (value, row, col) => {
    if (typeof value !== 'number' && !(value instanceof CellError)) return;
    let tested: Value | CellError;
    try {
      tested = context.at(range, row - summed.r0, col - summed.c0);
    } catch (error) {
      if (!(error instanceof CellError)) throw error;
      tested = error;
    }
    if (!matches(tested)) return;
    if (value instanceof CellError) throw value;
    list.push(value);
  });
  return list;
}

/** The position of `wanted` among `length` values: exact (0), or in sorted ones (1, -1). */
function search(wanted: Value, length: number, at: (i: number) => Value, mode: number): number {
  if (wanted === null) return notFound();
  const matches = typeof wanted === 'string' && /[*?~]/.test(wanted) ? wildcard(wanted) : undefined;
  let best = -1;
  for (let i = 0; i < length; i++) {
    const value = at(i);
    if (value === null || rank(value) !== rank(wanted)) continue;
    if (mode === 0) {
      if (matches ? matches(value as string) : compare(value, wanted) === 0) return i;
    } else if (compare(value, wanted) * mode <= 0) best = i;
    else break;
  }
  return best >= 0 ? best : notFound();
}

/** A looked-at cell that holds an error matches nothing. */
const quietly = (context: Context, range: Area, row: number, col: number): Value => {
  try {
    return context.at(range, row, col);
  } catch (error) {
    if (error instanceof CellError) return null;
    throw error;
  }
};

function lookup(context: Context, args: Node[], across: boolean): Value {
  const wanted = context.value(args[0]!);
  const table = area(context, args[1]!);
  const index = Math.floor(number(context, args[2]!));
  const approximate = args[3] ? toBoolean(context.value(args[3])) : true;
  const width = across ? table.r1 - table.r0 + 1 : table.c1 - table.c0 + 1;
  if (index < 1) invalid();
  if (index > width) fail('#REF!');
  const used = context.used(table);
  const found = search(
    wanted,
    across ? used.cols : used.rows,
    (i) => quietly(context, table, across ? 0 : i, across ? i : 0),
    approximate ? 1 : 0,
  );
  return context.at(table, across ? index - 1 : found, across ? found : index - 1);
}

function roundTo(value: number, digits: number, round: (n: number) => number): number {
  const places = Math.trunc(digits);
  const factor = 10 ** Math.abs(places);
  const scaled = places >= 0 ? value * factor : value / factor;
  if (!Number.isFinite(scaled)) return value;
  const whole = Math.sign(scaled) * round(round15(Math.abs(scaled)));
  return places >= 0 ? whole / factor : whole * factor;
}

const rounding = (round: (n: number) => number): Fn => ({
  min: 2,
  max: 2,
  run: (context, [a, b]) => roundTo(number(context, a!), number(context, b!), round),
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

/** A text a formula builds cannot outgrow a cell. */
const fits = (result: string) => (result.length <= 32_767 ? result : invalid());

export const FUNCTIONS: Record<string, Fn> = {
  SUM: aggregate(sum),
  AVERAGE: aggregate(average),
  MIN: aggregate((list) => extreme(list, Math.min)),
  MAX: aggregate((list) => extreme(list, Math.max)),
  PRODUCT: aggregate((list) => (list.length ? list.reduce((a, b) => a * b) : 0)),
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
  ROUND: rounding(Math.round),
  ROUNDUP: rounding(Math.ceil),
  ROUNDDOWN: rounding(Math.floor),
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
      return checkNumber(n - by * Math.floor(n / by));
    },
  },
  SUMIF: { min: 2, max: 3, ranges: (i) => i !== 1, run: (c, args) => sum(numbersIf(c, args)) },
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
      const factors = args.map((arg) => context.ref(arg) ?? number(context, arg));
      const shape = (factor: Area | number) =>
        typeof factor === 'number'
          ? '1x1'
          : `${factor.r1 - factor.r0 + 1}x${factor.c1 - factor.c0 + 1}`;
      if (factors.some((factor) => shape(factor) !== shape(factors[0]!))) invalid();
      const sizes = factors.map((f) =>
        typeof f === 'number' ? { rows: 1, cols: 1 } : context.used(f),
      );
      const rows = Math.max(...sizes.map((size) => size.rows));
      const cols = Math.max(...sizes.map((size) => size.cols));
      let total = 0;
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          let product = 1;
          for (const factor of factors) {
            const value = typeof factor === 'number' ? factor : context.at(factor, row, col);
            product *= typeof value === 'number' ? value : 0;
          }
          total += product;
        }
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
      // With one row, a lone position counts along it.
      if (!second && height === 1) [row, col] = [1, row];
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
      const across = range.r0 === range.r1;
      if (!across && range.c0 !== range.c1) notFound();
      const used = context.used(range);
      const mode = Math.sign(optional(context, c, 1));
      return (
        search(
          wanted,
          across ? used.cols : used.rows,
          (i) => quietly(context, range, across ? 0 : i, across ? i : 0),
          mode,
        ) + 1
      );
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
        else if (skipEmpty) {
          context.each(ref, (value) => {
            if (value instanceof CellError) throw value;
            add(toText(value));
          });
        } else {
          const { rows, cols } = context.used(ref);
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
      const length = optional(context, b, 1);
      return length < 0 ? invalid() : text(context, a!).slice(0, Math.floor(length));
    },
  },
  RIGHT: {
    min: 1,
    max: 2,
    run(context, [a, b]) {
      const length = Math.floor(optional(context, b, 1));
      const source = text(context, a!);
      return length < 0 ? invalid() : source.slice(Math.max(source.length - length, 0));
    },
  },
  MID: {
    min: 3,
    max: 3,
    run(context, [a, b, c]) {
      const start = Math.floor(number(context, b!));
      const length = Math.floor(number(context, c!));
      if (start < 1 || length < 0) invalid();
      return text(context, a!).slice(start - 1, start - 1 + length);
    },
  },
  LEN: textual((s) => s.length),
  TRIM: textual((s) => s.replace(/ +/g, ' ').replace(/^ | $/g, '')),
  UPPER: textual((s) => s.toUpperCase()),
  LOWER: textual((s) => s.toLowerCase()),
  TEXT: {
    min: 2,
    max: 2,
    run(context, [a, b]) {
      const value = context.value(a!);
      const format = text(context, b!);
      const n = typeof value === 'string' ? parseNumber(value) : toNumber(value);
      if (n === undefined) return value;
      return fits(formatNumber(format, n, context.date1904) ?? invalid());
    },
  },
  VALUE: {
    min: 1,
    max: 1,
    run(context, [a]) {
      const value = context.value(a!);
      return typeof value === 'boolean' ? invalid() : toNumber(value);
    },
  },
  TODAY: { min: 0, max: 0, volatile: true, run: (context) => now(context, false) },
  NOW: { min: 0, max: 0, volatile: true, run: (context) => now(context, true) },
  DATE: {
    min: 3,
    max: 3,
    run(context, args) {
      const [year, month, day] = args.map((arg) => Math.floor(number(context, arg))) as [
        number,
        number,
        number,
      ];
      const full = year >= 0 && year < 1900 ? year + 1900 : year;
      if (full < 0 || full > 9999) fail('#NUM!');
      const serial = serialOf(full, month, day, context.date1904);
      return serial >= 0 ? serial : fail('#NUM!');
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
