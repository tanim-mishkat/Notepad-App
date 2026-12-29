import { signatureOf } from './excelFunctions';
import { colIndex, stripPrefixes, tokenize, type Token } from './refs';
import { MAX_COLS, type Cell } from './types';

// Formulas as files hold them. Excel refuses the whole file for one it cannot read, so nothing is
// written as a formula that has not passed here.

export type Kind =
  /** Excel reads it. */
  | 'formula'
  /** Excel reads it, but it uses a name that a saved file does not carry. */
  | 'named'
  /** It points outside the workbook, or into a table. */
  | 'foreign'
  /** Excel would refuse the file. */
  | 'invalid';

/** Excel's limits. */
const MAX_LENGTH = 8192;
const MAX_STRING = 255;
const MAX_NAME = 255;
const MAX_ARGS = 255;
const MAX_NESTED = 64;
/** Ours, so that brackets cannot exhaust the stack: Excel reads at least 200. */
const MAX_PARENS = 256;

const ERRORS = /#(NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|GETTING_DATA)$/i;
const BINARY = new Set(['=', '<>', '<', '>', '<=', '>=', '&', '+', '-', '*', '/', '^']);
/** Names Excel takes for references in its other notation, or for the start of one. */
const R1C1 = /^(r\d*(c\d*)?|c\d*)$|^(r|rc|c)\d/i;
/**
 * Sheet names Excel only reads in quotes: ones that start with `.`, booleans, names that only
 * begin like the other notation, and a 3D range starting with a digit that is not all digits.
 */
const BARE_SHEET =
  /^(\.|(true|false)!|(?!(r\d*(c\d*)?|c\d*)!)(r|rc|c)\d[^'!]*!|(?!\d+:\d+!)\d[^'!]*:[^!]*!)/i;

/** A name that begins as a cell reference does. */
const CELL_START = /^[A-Z]{1,3}\d+[_.?\\\p{L}\p{M}]/iu;

const conditional = (i: number) => i === 0 || i % 2 === 1;
const first = (i: number) => i === 0;
/** Arguments that have to be references, by their place. */
const REFERENCES: Record<string, (i: number) => boolean> = {
  AREAS: first,
  AVERAGEIF: (i) => i === 0 || i === 2,
  AVERAGEIFS: conditional,
  CELL: (i) => i === 1,
  COLUMN: first,
  COUNTBLANK: first,
  COUNTIF: first,
  COUNTIFS: (i) => i % 2 === 0,
  MAXIFS: conditional,
  MINIFS: conditional,
  OFFSET: first,
  PHONETIC: first,
  RANK: (i) => i === 1,
  'RANK.AVG': (i) => i === 1,
  'RANK.EQ': (i) => i === 1,
  ROW: first,
  SUBTOTAL: (i) => i > 0,
  SUMIF: (i) => i === 0 || i === 2,
  SUMIFS: conditional,
};
for (const name of 'AVERAGE COUNT COUNTA GET MAX MIN PRODUCT STDEV STDEVP SUM VAR VARP'.split(
  ' ',
)) {
  REFERENCES[`D${name}`] = first;
}
/** The functions whose result can be a reference; so can that of any we do not know. */
const RETURNS_REFERENCE = new Set(
  'ANCHORARRAY CHOOSE IF IFS INDEX INDIRECT LET OFFSET SINGLE SWITCH TRIMRANGE XLOOKUP'.split(' '),
);
// eslint-disable-next-line no-control-regex
const UNWRITABLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u;

class Invalid extends Error {}
const invalid = (): never => {
  throw new Invalid();
};

interface Read {
  named: boolean;
  /** Tokens naming a parameter of `LET` or `LAMBDA`, which files prefix. */
  params: Set<Token>;
}

const plainName = (text: string) => text.replace(/_xl(?:fn|ws|pm)\./gi, '');

/** Checks the grammar of a formula; throws `Invalid`. */
function walk(all: Token[]): Read {
  const tokens: Token[] = [];
  const spaced: boolean[] = [];
  let gap = false;
  for (const token of all) {
    if (token.type === 'space') {
      if (!/^[ \r\n]+$/.test(token.text)) invalid();
      gap = true;
      continue;
    }
    spaced[tokens.length] = gap;
    tokens.push(token);
    gap = false;
  }
  const result: Read = { named: false, params: new Set() };
  const declared = new Set<string>();
  let at = 0;
  let nested = 0;
  let parens = 0;
  const peek = () => tokens[at];
  const is = (text: string) => {
    const token = peek();
    return (token?.type === 'op' || token?.type === 'other') && token.text === text;
  };
  const eat = (text: string) => is(text) && !!++at;
  const expect = (text: string) => {
    if (!eat(text)) invalid();
  };

  /** The answers say whether it can stand where a reference must. */
  function expression(): boolean {
    let ref = operand();
    while (peek()?.type === 'op' && BINARY.has(peek()!.text)) {
      at++;
      operand();
      ref = false;
    }
    return ref;
  }

  function operand(): boolean {
    let signed = false;
    for (;;) {
      if (eat('+')) {
        // Excel takes the 1 of `+1:1` for a number, and then has a colon too many.
        if (peek()?.type === 'ref' && /^\d/.test(peek()!.text)) invalid();
      } else if (!eat('-')) break;
      signed = true;
    }
    const ref = reference();
    while (eat('%')) signed = true;
    return ref && !signed;
  }

  /** `a:b`, and `a b` for the cells both cover. */
  function reference(): boolean {
    let ref = primary();
    for (;;) {
      const next = peek();
      const joined = is(':');
      const crossed =
        spaced[at] &&
        ref &&
        next !== undefined &&
        (['ref', 'name', 'func', 'error'].includes(next.type) || is('('));
      if (!joined && !crossed) return ref;
      if (joined) {
        // Excel reads `A1:B2.` as the range and then a stray dot.
        if (CELL_START.test(tokens[at - 1]!.text) || CELL_START.test(tokens[at + 1]?.text ?? '')) {
          invalid();
        }
        at++;
      }
      if (!ref || !primary()) invalid();
      ref = true;
    }
  }

  function primary(): boolean {
    const token = tokens[at++] ?? invalid();
    switch (token.type) {
      case 'number':
        if (!Number.isFinite(Number(token.text))) invalid();
        return false;
      case 'string':
        if (token.text.slice(1, -1).replaceAll('""', '"').length > MAX_STRING) invalid();
        return false;
      case 'boolean':
        return false;
      case 'ref':
        if (BARE_SHEET.test(token.text)) invalid();
        return true;
      case 'error': {
        if (!ERRORS.test(token.text) || BARE_SHEET.test(token.text)) invalid();
        const gone = /#REF!$/i.test(token.text);
        // Of the errors, only a lost reference is read with a sheet.
        if (!gone && token.text.lastIndexOf('#') > 0) invalid();
        return gone;
      }
      case 'name':
        return name(token);
      case 'func':
        return call(token);
      default:
        if (token.text === '(') return group();
        if (token.text === '{') return array();
        return invalid();
    }
  }

  function name(token: Token): boolean {
    const bang = token.text.lastIndexOf('!');
    const bare = token.text.slice(bang + 1);
    if (/^(true|false)$/i.test(bare)) return bang < 0 ? false : invalid();
    if (BARE_SHEET.test(token.text) || R1C1.test(bare) || bare.length > MAX_NAME) invalid();
    if (declared.has(plainName(bare).toLowerCase())) result.params.add(token);
    else result.named = true;
    return true;
  }

  /** In brackets, commas make a union of references. */
  function group(): boolean {
    if (++parens > MAX_PARENS) invalid();
    let ref = expression();
    while (eat(',')) {
      if (!ref || !expression()) invalid();
      ref = true;
    }
    expect(')');
    parens--;
    return ref;
  }

  function constant() {
    const signed = eat('-') || eat('+');
    const token = tokens[at++] ?? invalid();
    if (token.type === 'number') return;
    const named = token.type === 'name' && /^(true|false)$/i.test(token.text);
    const fine =
      token.type === 'boolean' ||
      named ||
      (token.type === 'string' && token.text.length <= MAX_STRING + 2) ||
      (token.type === 'error' && ERRORS.test(token.text) && !token.text.includes('!#'));
    if (signed || !fine) invalid();
  }

  /** `{1,2;3,4}`: constants only, in rows of one length. */
  function array(): boolean {
    let width: number | undefined;
    do {
      let length = 0;
      do {
        constant();
        length++;
      } while (eat(','));
      if (length !== (width ??= length)) invalid();
    } while (eat(';'));
    expect('}');
    return false;
  }

  /** Whether the result can stand where a reference must. */
  function call(token: Token): boolean {
    const written = plainName(token.text);
    const upper = written.toUpperCase();
    const signature = signatureOf(upper);
    if (declared.has(written.toLowerCase())) result.params.add(token);
    else if (!signature) {
      // A cell cannot be called.
      const cell = /^([A-Z]{1,3})\d+$/.exec(upper);
      if (cell && colIndex(cell[1]!) < MAX_COLS) invalid();
      if (R1C1.test(written) || written.length > MAX_NAME) invalid();
      result.named = true;
    }
    if (++nested > MAX_NESTED) invalid();
    expect('(');
    let count = 0;
    const defines = upper === 'LET' || upper === 'LAMBDA';
    const needs = REFERENCES[upper];
    if (!eat(')')) {
      do {
        const parameter =
          defines && peek()?.type === 'name' && (upper === 'LAMBDA' || count % 2 === 0);
        // The last argument is the result, never a parameter.
        if (parameter && tokens[at + 1]?.text === ',') {
          declared.add(plainName(peek()!.text).toLowerCase());
          result.params.add(tokens[at++]!);
        } else {
          const empty = is(',') || is(')');
          const reference = !empty && expression();
          if (needs?.(count) && !reference) invalid();
        }
        count++;
      } while (eat(','));
      expect(')');
    }
    nested--;
    if (count > MAX_ARGS) invalid();
    if (!signature) return true;
    if (count < signature.min || count > signature.max) invalid();
    if (signature.paired && (count - signature.min) % 2) invalid();
    return RETURNS_REFERENCE.has(upper);
  }

  expression();
  if (at < tokens.length) invalid();
  return result;
}

export function classify(formula: string): Kind {
  if (formula.length > MAX_LENGTH || UNWRITABLE.test(formula)) return 'invalid';
  let tokens: Token[];
  try {
    tokens = tokenize(formula);
  } catch {
    return 'invalid';
  }
  // Links to other files and tables, DDE (`app|topic!item`), and what `.xlsb` cannot name.
  const foreign = tokens.some((token) =>
    token.type === 'ref'
      ? token.external || token.prefix.includes('SH33TJS')
      : token.type !== 'string' && /[[|]|SH33TJS/.test(token.text),
  );
  if (foreign) return 'foreign';
  try {
    return walk(tokens).named ? 'named' : 'formula';
  } catch (error) {
    if (error instanceof Invalid) return 'invalid';
    throw error;
  }
}

/** What a saved file gets for a formula cell: the formula, its last result, or its source. */
export function savedAs(cell: Cell): 'formula' | 'value' | 'text' {
  const kind = classify(cell.formula!);
  if (kind === 'formula') return 'formula';
  if (kind === 'foreign') return 'value';
  if (cell.value !== null) return 'value';
  if (kind === 'invalid') return 'text';
  // Excel says `#NAME?` for a name it lacks too, so then nothing is lost.
  return !cell.error || cell.error === '#NAME?' ? 'formula' : 'value';
}

/** The formula as an `.xlsx` file stores it. */
export function addPrefixes(formula: string): string {
  let tokens: Token[];
  try {
    tokens = tokenize(formula);
  } catch {
    return formula;
  }
  let params = new Set<Token>();
  if (/\b(let|lambda)\(/i.test(formula)) {
    try {
      params = walk(tokens).params;
    } catch (error) {
      if (!(error instanceof Invalid)) throw error;
    }
  }
  return tokens
    .map((token) => {
      if (/_xl/i.test(token.text)) return token.text;
      if (params.has(token)) return `_xlpm.${token.text}`;
      return token.type === 'func'
        ? (signatureOf(token.text)?.prefix ?? '') + token.text
        : token.text;
    })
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
