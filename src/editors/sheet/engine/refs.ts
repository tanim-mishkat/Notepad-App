import { MAX_COLS, MAX_ROWS } from './types';

// A formula as tokens, and the rewriting of its references. Rewriting works on the tokens, so
// every other character stays as written, even in formulas that cannot be evaluated.

/** A corner of a reference. A whole column has no `row`, a whole row no `col`. */
export interface Point {
  row?: number;
  col?: number;
  rowAbs?: boolean;
  colAbs?: boolean;
}

export interface Ref {
  type: 'ref';
  text: string;
  /** The sheet as written with its `!`, or empty. */
  prefix: string;
  /** Unquoted. */
  sheet?: string;
  /** The far end of a `Sheet1:Sheet3!A1` reference. */
  sheet2?: string;
  /** Points into another workbook: never rewritten or followed. */
  external?: boolean;
  a: Point;
  b?: Point;
}

export type Token =
  | Ref
  | {
      type: 'number' | 'string' | 'boolean' | 'error' | 'func' | 'name' | 'op' | 'space' | 'other';
      text: string;
    };

/** A formula that cannot be evaluated; `code` is what its cell shows. */
export class FormulaError extends Error {
  readonly code: '#NAME?' | '#VALUE!' | '#ERROR!';

  constructor(code: FormulaError['code']) {
    super(code);
    this.code = code;
  }
}

/** Not even well formed: it must never be written into a file as a formula. */
export const badSyntax = () => new FormulaError('#ERROR!');

export function colName(col: number): string {
  let name = '';
  for (let n = col + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
}

export function colIndex(name: string): number {
  let n = 0;
  for (const letter of name.toUpperCase()) n = n * 26 + letter.charCodeAt(0) - 64;
  return n - 1;
}

export const cellName = (row: number, col: number) => `${colName(col)}${row + 1}`;

const QUOTED = String.raw`'(?:[^']|'')+'`;
const PLAIN = String.raw`[\p{L}\p{N}_.]+`;
const PREFIX = String.raw`(?:${QUOTED}|(?:\[[^\]]*\])?${PLAIN}(?::${PLAIN})?)!`;
const CELL = String.raw`\$?[A-Za-z]{1,3}\$?\d{1,7}`;
const BODY = String.raw`(?:${CELL}(?::${CELL})?|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?\d{1,7}:\$?\d{1,7})`;
const ERROR = String.raw`#(?:NULL!|DIV/0!|VALUE!|REF!|NAME\?|NUM!|N/A|CIRC!|SPILL!|CALC!|ERROR!|GETTING_DATA)`;

const sticky = (source: string) => new RegExp(source, 'uy');

const REF = sticky(String.raw`(${PREFIX})?(${BODY})(?![\p{L}\p{N}_.(!])`);
const PATTERNS: [Exclude<Token['type'], 'ref'>, RegExp][] = [
  ['space', sticky(String.raw`\s+`)],
  ['string', sticky(String.raw`"(?:[^"]|"")*"`)],
  ['error', sticky(String.raw`(?:${PREFIX})?${ERROR}`)],
  ['number', sticky(String.raw`(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?`)],
  ['func', sticky(String.raw`[\p{L}_\\][\p{L}\p{N}_.]*(?=\()`)],
  ['boolean', sticky(String.raw`(?:TRUE|FALSE|true|false|True|False)(?![\p{L}\p{N}_.(!])`)],
  ['name', sticky(String.raw`(?:${PREFIX})?[\p{L}_\\][\p{L}\p{N}_.?\\]*`)],
  ['op', sticky(String.raw`<>|<=|>=|[-+*/^&=<>%(),:]`)],
];

function parsePoint(text: string): Point | undefined {
  const [, colAbs, letters, rowAbs, digits] = /^(\$?)([A-Za-z]*)(\$?)(\d*)$/.exec(text)!;
  const point: Point = {};
  if (letters) {
    point.col = colIndex(letters);
    point.colAbs = !!colAbs;
    if (point.col >= MAX_COLS) return;
  }
  if (digits) {
    point.row = Number(digits) - 1;
    // In a whole row reference the only `$` comes first.
    point.rowAbs = !!(letters ? rowAbs : colAbs || rowAbs);
    if (point.row < 0 || point.row >= MAX_ROWS) return;
  }
  return point;
}

function parseRef(text: string, prefix: string, body: string): Ref | undefined {
  const [a, b] = body.split(':').map(parsePoint);
  if (!a || (body.includes(':') && !b)) return;
  const ref: Ref = { type: 'ref', text, prefix, a, ...(b && { b }) };
  if (prefix) {
    let sheet = prefix.slice(0, -1);
    if (sheet.startsWith("'")) sheet = sheet.slice(1, -1).replaceAll("''", "'");
    if (sheet.includes('[')) ref.external = true;
    const colon = sheet.indexOf(':');
    if (colon >= 0) {
      ref.sheet2 = sheet.slice(colon + 1);
      sheet = sheet.slice(0, colon);
    }
    ref.sheet = sheet;
  }
  return ref;
}

/** A balanced `[...]`, as in `Table1[[#This Row],[A1]]`: its insides are not references. */
function bracketEnd(formula: string, start: number): number {
  let depth = 0;
  for (let i = start; i < formula.length; i++) {
    if (formula[i] === '[') depth++;
    else if (formula[i] === ']' && --depth === 0) return i + 1;
  }
  throw badSyntax();
}

/** The tokens' texts joined are the formula. Throws on an open string, quote or bracket. */
export function tokenize(formula: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  const match = (pattern: RegExp) => {
    pattern.lastIndex = at;
    return pattern.exec(formula);
  };
  while (at < formula.length) {
    let token: Token | undefined;
    const ref = match(REF);
    if (ref) token = parseRef(ref[0], ref[1] ?? '', ref[2]!);
    if (!token) {
      for (const [type, pattern] of PATTERNS) {
        const found = match(pattern);
        if (!found) continue;
        token = { type, text: found[0] };
        break;
      }
    }
    if (!token) {
      if (formula[at] === '"' || formula[at] === "'") throw badSyntax();
      const end = formula[at] === '[' ? bracketEnd(formula, at) : at + 1;
      token = { type: 'other', text: formula.slice(at, end) };
    }
    tokens.push(token);
    at += token.text.length;
  }
  return tokens;
}

/** Whether a sheet name has to be quoted in a formula. */
export const quoteSheet = (name: string) =>
  /^[\p{L}_][\p{L}\p{N}_.]*$/u.test(name) &&
  !/^([A-Za-z]{1,3}\d+|[Rr]\d*[Cc]\d*|TRUE|FALSE)$/i.test(name)
    ? name
    : `'${name.replaceAll("'", "''")}'`;

const printPoint = ({ row, col, rowAbs, colAbs }: Point) =>
  (col === undefined ? '' : `${colAbs ? '$' : ''}${colName(col)}`) +
  (row === undefined ? '' : `${rowAbs ? '$' : ''}${row + 1}`);

export const printRef = ({ prefix, a, b }: Ref) =>
  prefix + printPoint(a) + (b ? `:${printPoint(b)}` : '');

/** `null` turns the reference into `#REF!`, `undefined` leaves it as written. */
type Change = (ref: Ref) => Ref | null | undefined;

/** The formula with its references changed. One that cannot be read at all stays as it is. */
export function rewrite(formula: string, change: Change): string {
  let tokens: Token[];
  try {
    tokens = tokenize(formula);
  } catch {
    return formula;
  }
  return tokens
    .map((token) => {
      if (token.type !== 'ref' || token.external) return token.text;
      const next = change(token);
      return next === undefined ? token.text : next === null ? '#REF!' : printRef(next);
    })
    .join('');
}

/** As a copy of the formula moved by this much reads: `$` parts stay. */
export function shiftRefs(formula: string, rows: number, cols: number): string {
  if (!rows && !cols) return formula;
  const move = (point: Point): Point | null => {
    const next = { ...point };
    if (next.row !== undefined && !next.rowAbs) next.row += rows;
    if (next.col !== undefined && !next.colAbs) next.col += cols;
    const outside =
      (next.row !== undefined && (next.row < 0 || next.row >= MAX_ROWS)) ||
      (next.col !== undefined && (next.col < 0 || next.col >= MAX_COLS));
    return outside ? null : next;
  };
  return rewrite(formula, (ref) => {
    const a = move(ref.a);
    const b = ref.b && move(ref.b);
    return a && b !== null ? { ...ref, a, b } : null;
  });
}

/** Rows or columns inserted (`count > 0`) before `at`, or `-count` of them deleted from `at`. */
export interface Splice {
  axis: 'row' | 'col';
  at: number;
  count: number;
}

/**
 * Where the span `from..to` ends up, or null when all of it is deleted. A span that rows are
 * inserted into grows, one that loses rows shrinks.
 */
export function spliceSpan(
  from: number,
  to: number,
  { axis, at, count }: Splice,
): [number, number] | null {
  const max = (axis === 'row' ? MAX_ROWS : MAX_COLS) - 1;
  if (count > 0) {
    if (from >= at) from += count;
    if (to >= at) to += count;
    return from > max ? null : [from, Math.min(to, max)];
  }
  const end = at - count;
  if (from >= at && to < end) return null;
  if (from >= end) from += count;
  else if (from >= at) from = at;
  if (to >= end) to += count;
  else if (to >= at) to = at - 1;
  return [from, to];
}

const sameSheet = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The formula after rows or columns of the sheet `target` move. `host` is its own sheet. */
export function spliceRefs(formula: string, host: string, target: string, splice: Splice): string {
  const { axis } = splice;
  return rewrite(formula, (ref) => {
    if (ref.sheet2 !== undefined || !sameSheet(ref.sheet ?? host, target)) return;
    const { a, b = a } = ref;
    const from = a[axis];
    const to = b[axis];
    // A whole column has no rows to move, and a whole row no columns.
    if (from === undefined || to === undefined) return;
    const low = Math.min(from, to);
    const span = spliceSpan(low, Math.max(from, to), splice);
    if (!span) return null;
    const [first, second] = from === low ? span : [span[1], span[0]];
    if (first === from && second === to) return;
    return {
      ...ref,
      a: { ...a, [axis]: first },
      ...(ref.b && { b: { ...ref.b, [axis]: second } }),
    };
  });
}

/** `name` undefined: the sheet is deleted. */
export function renameRefs(formula: string, from: string, name: string | undefined): string {
  return rewrite(formula, (ref) => {
    const first = ref.sheet !== undefined && sameSheet(ref.sheet, from);
    const last = ref.sheet2 !== undefined && sameSheet(ref.sheet2, from);
    if (!first && !last) return;
    if (name === undefined) return ref.sheet2 === undefined ? null : undefined;
    const sheet = first ? name : ref.sheet!;
    const sheet2 = last ? name : ref.sheet2;
    const prefix =
      sheet2 === undefined
        ? `${quoteSheet(sheet)}!`
        : [sheet, sheet2].every((part) => quoteSheet(part) === part)
          ? `${sheet}:${sheet2}!`
          : `'${`${sheet}:${sheet2}`.replaceAll("'", "''")}'!`;
    return { ...ref, sheet, sheet2, prefix };
  });
}

/** Newer functions are stored in files with a prefix that nobody types or wants to see. */
export const stripPrefixes = (formula: string) =>
  formula.includes('_xl')
    ? tokenize(formula)
        .map((token) =>
          token.type === 'func' || token.type === 'name'
            ? token.text.replace(/_xl(?:fn|ws|pm)\./gi, '')
            : token.text,
        )
        .join('')
    : formula;

const FUTURE: Record<string, string> = {
  CONCAT: '_xlfn.',
  TEXTJOIN: '_xlfn.',
  IFNA: '_xlfn.',
  IFS: '_xlfn.',
  SWITCH: '_xlfn.',
  MAXIFS: '_xlfn.',
  MINIFS: '_xlfn.',
  XLOOKUP: '_xlfn.',
  XMATCH: '_xlfn.',
  LET: '_xlfn.',
  UNIQUE: '_xlfn.',
  SEQUENCE: '_xlfn.',
  SORT: '_xlfn._xlws.',
  FILTER: '_xlfn._xlws.',
};

/** The formula as an `.xlsx` file stores it. */
export function addPrefixes(formula: string): string {
  let tokens: Token[];
  try {
    tokens = tokenize(formula);
  } catch {
    return formula;
  }
  return tokens
    .map((token) =>
      token.type === 'func' ? (FUTURE[token.text.toUpperCase()] ?? '') + token.text : token.text,
    )
    .join('');
}

/** A file's formula without the prefixes, where `addPrefixes` will put back the same ones. */
export function fromFile(formula: string): string {
  if (!formula.includes('_xl')) return formula;
  try {
    const plain = stripPrefixes(formula);
    return addPrefixes(plain) === formula ? plain : formula;
  } catch {
    return formula;
  }
}
