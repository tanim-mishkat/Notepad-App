import { FUNCTIONS } from './functions';
import { badSyntax, FormulaError, tokenize, type Ref, type Token } from './refs';
import { MAX_COLS, MAX_ROWS, type Range } from './types';

export interface RefNode {
  type: 'ref';
  /** Absent for the formula's own sheet. */
  sheet?: string;
  range: Range;
}

export type Node =
  | RefNode
  | { type: 'literal'; value: number | string | boolean }
  | { type: 'error'; code: string }
  /** A left out argument, as in `IF(A1,,2)`. */
  | { type: 'empty' }
  | { type: 'unary'; op: '-' | '+' | '%'; arg: Node }
  /** `last` marks a `+` or `-` that is the formula's final step, which snaps to zero. */
  | { type: 'binary'; op: string; left: Node; right: Node; last?: true }
  | { type: 'call'; name: string; args: Node[] };

export interface Compiled {
  node: Node;
  refs: RefNode[];
  volatile: boolean;
}

/** Excel's own limits on a formula and on nesting. */
const MAX_LENGTH = 8192;
const MAX_DEPTH = 256;

/** Loosest first; each level is left-associative. */
const LEVELS = [['=', '<>', '<', '>', '<=', '>='], ['&'], ['+', '-'], ['*', '/'], ['^']];

const unsupported = () => new FormulaError('#NAME?');

const isRange = (node: Node) =>
  node.type === 'ref' && (node.range.r0 !== node.range.r1 || node.range.c0 !== node.range.c1);

/** For places that want one value: spilling and implicit intersection are not supported. */
function single(node: Node): Node {
  if (isRange(node)) throw new FormulaError('#VALUE!');
  return node;
}

/** A spreadsheet keeps 15 digits of a number that is typed: the rest become zeros. */
function typedNumber(text: string): number {
  const [mantissa = '', exponent] = text.split(/e/i);
  let kept = 0;
  const digits = mantissa.replace(/\d/g, (digit) => {
    if (kept || digit !== '0') kept++;
    return kept > 15 ? '0' : digit;
  });
  return Number(exponent === undefined ? digits : `${digits}e${exponent}`);
}

/** The cells of a reference, or of the one that `INDEX` picks from. */
const sourceOf = (node: Node): RefNode | undefined =>
  node.type === 'ref'
    ? node
    : node.type === 'call' && node.name === 'INDEX' && node.args[0]?.type === 'ref'
      ? node.args[0]
      : undefined;

/**
 * `SUMIF(A1:A9,x,B1)` adds up B1:B9: the cells it reads take their size from the tested ones.
 */
function summedRef(args: Node[]): RefNode | undefined {
  const [tested, , summed] = args;
  if (!tested || !summed) return;
  const shape = sourceOf(tested)?.range;
  const from = sourceOf(summed);
  if (!shape || !from) return;
  const { r0, c0, r1, c1 } = from.range;
  return {
    ...from,
    range: {
      r0,
      c0,
      r1: Math.min(Math.max(r1, r0 + shape.r1 - shape.r0), MAX_ROWS - 1),
      c1: Math.min(Math.max(c1, c0 + shape.c1 - shape.c0), MAX_COLS - 1),
    },
  };
}

function toRef(ref: Ref): RefNode {
  if (ref.external || ref.sheet2 !== undefined) throw unsupported();
  const { a, b = a } = ref;
  return {
    type: 'ref',
    sheet: ref.sheet,
    range: {
      r0: Math.min(a.row ?? 0, b.row ?? 0),
      r1: Math.max(a.row ?? MAX_ROWS - 1, b.row ?? MAX_ROWS - 1),
      c0: Math.min(a.col ?? 0, b.col ?? 0),
      c1: Math.max(a.col ?? MAX_COLS - 1, b.col ?? MAX_COLS - 1),
    },
  };
}

function parse(tokens: Token[]): Compiled {
  let at = 0;
  let depth = 0;
  let volatile = false;
  const refs: RefNode[] = [];
  const grouped = new Set<Node>();
  const peek = () => tokens[at];
  const isOp = (text: string) => peek()?.type === 'op' && peek()!.text === text;
  const eat = (text: string) => isOp(text) && !!++at;
  const expect = (text: string) => {
    if (eat(text)) return;
    // A union `(A1,B1)` or an intersection is valid Excel that is not supported.
    const next = peek();
    throw next && (next.type !== 'op' || next.text === ':' || next.text === ',')
      ? unsupported()
      : badSyntax();
  };

  function expression(level = 0): Node {
    if (level === LEVELS.length) return unary();
    let left = expression(level + 1);
    while (peek()?.type === 'op' && LEVELS[level]!.includes(peek()!.text)) {
      const op = tokens[at++]!.text;
      left = { type: 'binary', op, left: single(left), right: single(expression(level + 1)) };
    }
    return left;
  }

  // In Excel a sign binds tighter than `^`: -2^2 is 4.
  function unary(): Node {
    if (++depth > MAX_DEPTH) throw unsupported();
    let node: Node;
    if (isOp('-') || isOp('+')) {
      const op = tokens[at++]!.text as '-' | '+';
      node = { type: 'unary', op, arg: single(unary()) };
    } else {
      node = primary();
      while (eat('%')) node = { type: 'unary', op: '%', arg: single(node) };
    }
    depth--;
    return node;
  }

  function primary(): Node {
    const token = tokens[at++];
    if (!token) throw badSyntax();
    switch (token.type) {
      case 'number': {
        const value = typedNumber(token.text);
        if (!Number.isFinite(value)) throw badSyntax();
        return { type: 'literal', value };
      }
      case 'string':
        return { type: 'literal', value: token.text.slice(1, -1).replaceAll('""', '"') };
      case 'boolean':
        return { type: 'literal', value: token.text.toUpperCase() === 'TRUE' };
      case 'error':
        return { type: 'error', code: token.text.slice(token.text.lastIndexOf('#')).toUpperCase() };
      case 'ref': {
        const node = toRef(token);
        refs.push(node);
        return node;
      }
      case 'func':
        return call(token.text);
      case 'op': {
        if (token.text !== '(') throw badSyntax();
        const node = expression();
        expect(')');
        grouped.add(node);
        return node;
      }
      // Defined names, array constants, structured references.
      default:
        throw unsupported();
    }
  }

  function call(written: string): Node {
    const name = written.replace(/_xl(?:fn|ws)\./gi, '').toUpperCase();
    expect('(');
    const args: Node[] = [];
    if (!eat(')')) {
      do {
        args.push(isOp(',') || isOp(')') ? { type: 'empty' } : expression());
      } while (eat(','));
      expect(')');
    }
    const fn = Object.hasOwn(FUNCTIONS, name) ? FUNCTIONS[name]! : undefined;
    if (!fn) throw unsupported();
    if (args.length < fn.min || args.length > fn.max) throw badSyntax();
    args.forEach((arg, i) => {
      if (!fn.ranges?.(i)) single(arg);
    });
    if (fn.volatile) volatile = true;
    if (name === 'SUMIF' || name === 'AVERAGEIF') {
      const summed = summedRef(args);
      if (summed) refs.push(summed);
    }
    return { type: 'call', name, args };
  }

  const node = single(expression());
  const rest = peek();
  if (rest) throw rest.type === 'op' && rest.text !== ':' ? badSyntax() : unsupported();
  if (node.type === 'binary' && (node.op === '+' || node.op === '-') && !grouped.has(node)) {
    node.last = true;
  }
  return { node, refs, volatile };
}

const cache = new Map<string, Compiled | FormulaError>();

/** Throws `FormulaError`. Results are remembered: undo compiles the same formulas again. */
export function compile(formula: string): Compiled {
  let result = cache.get(formula);
  if (!result) {
    try {
      if (formula.length > MAX_LENGTH) throw unsupported();
      result = parse(tokenize(formula).filter((token) => token.type !== 'space'));
    } catch (error) {
      if (!(error instanceof FormulaError)) throw error;
      result = error;
    }
    if (cache.size >= 200_000) cache.clear();
    cache.set(formula, result);
  }
  if (result instanceof FormulaError) throw result;
  return result;
}
