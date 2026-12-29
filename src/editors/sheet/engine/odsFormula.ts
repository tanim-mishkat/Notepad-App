import { quoteSheet, tokenize, type Ref, type Token } from './refs';

// Formulas to and from OpenFormula, the syntax of OpenDocument: `SUM([.A1:.B2];1)`.

/** Excel functions that other programs know under a vendor name. */
const VENDOR = new Set([
  'CONCAT',
  'TEXTJOIN',
  'IFS',
  'SWITCH',
  'MAXIFS',
  'MINIFS',
  'XLOOKUP',
  'XMATCH',
]);

const sheetPart = (name: string) =>
  `$${quoteSheet(name) === name ? name : `'${name.replaceAll("'", "''")}'`}`;

function openRef({ prefix, sheet, text }: Ref) {
  const [first, second] = text.slice(prefix.length).split(':');
  const start = `${sheet === undefined ? '' : sheetPart(sheet)}.${first}`;
  return second ? `[${start}:.${second}]` : `[${start}]`;
}

/**
 * The value of `table:formula`. What OpenFormula cannot express is written in Excel's own
 * syntax, which spreadsheet programs also read.
 */
export function toOpenFormula(formula: string): string {
  const excel = `msoxl:=${formula}`;
  let tokens: Token[];
  try {
    tokens = tokenize(formula);
  } catch {
    return excel;
  }
  let out = 'of:=';
  // Whether each open parenthesis holds a function's arguments.
  const calls: boolean[] = [];
  let call = false;
  for (const token of tokens) {
    if (token.type === 'ref') {
      if (token.external || token.sheet2 !== undefined) return excel;
      out += openRef(token);
    } else if (token.type === 'other' || token.type === 'name') return excel;
    else if (token.type === 'error') {
      if (!token.text.startsWith('#')) return excel;
      out += token.text;
    } else if (token.type === 'func') {
      const name = token.text.replace(/^_xl(?:fn|ws)\./i, '');
      const upper = name.toUpperCase();
      if (name !== token.text && !VENDOR.has(upper) && upper !== 'IFNA') return excel;
      out += VENDOR.has(upper) ? `COM.MICROSOFT.${upper}` : name;
      call = true;
      continue;
    } else if (token.text === '(') {
      calls.push(call);
      out += '(';
    } else if (token.text === ')') {
      calls.pop();
      out += ')';
    } else if (token.type === 'op' && token.text === ',') out += calls.at(-1) ? ';' : '~';
    else out += token.text;
    call = false;
  }
  return out;
}

const REFERENCE = /^\$?('(?:[^']|'')*'|[^.':]*)\.(.*)$/;

/** `$'My sheet'.A1:.B2` as `'My sheet'!A1:B2`. */
function a1Ref(inside: string): string {
  if (inside.includes('#REF!')) return '#REF!';
  const corners = inside.match(/(?:'(?:[^']|'')*'|[^:'])+/g) ?? [];
  let sheet = '';
  const cells = corners.map((corner, i) => {
    const [, name = '', cell = corner] = REFERENCE.exec(corner) ?? [];
    if (i === 0 && name) {
      const plain = name.startsWith("'") ? name.slice(1, -1).replaceAll("''", "'") : name;
      sheet = `${quoteSheet(plain)}!`;
    }
    return cell;
  });
  return sheet + cells.join(':');
}

const OPEN =
  /("(?:[^"]|"")*")|\[((?:'(?:[^']|'')*'|[^\]'])*)\]|(COM\.MICROSOFT\.)|(\$\$)|([{}])|([;~!|])|[\s\S]/gi;

export function fromOpenFormula(source: string): string {
  if (source.startsWith('msoxl:=')) return source.slice(7);
  const formula = source.replace(/^(?:of:|oooc:)?=/, '');
  let braces = 0;
  let out = '';
  for (const [all, string, ref, vendor, name, brace, separator] of formula.matchAll(OPEN)) {
    if (string) out += string;
    else if (ref !== undefined) out += a1Ref(ref);
    else if (vendor) out += '_xlfn.';
    // `$$` marks a defined name.
    else if (name) continue;
    else if (brace) {
      braces += brace === '{' ? 1 : -1;
      out += brace;
    } else if (separator === ';' || separator === '~') out += ',';
    else if (separator === '!') out += ' ';
    else if (separator === '|') out += braces ? ';' : '|';
    else out += all;
  }
  return out;
}
