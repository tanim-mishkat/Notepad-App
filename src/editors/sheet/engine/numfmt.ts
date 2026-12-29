// Number format codes, rendered as Excel renders them. Numbers are rounded on their decimal
// digits, half away from zero; month and day names are English whatever the code's locale.

interface Token {
  kind:
    'lit' | 'digit' | 'point' | 'comma' | 'percent' | 'exp' | 'slash' | 'at' | 'general' | 'date';
  text: string;
}

interface Section {
  tokens: Token[];
  condition?: { op: string; value: number };
  date: boolean;
  text: boolean;
}

interface Format {
  numbers: Section[];
  /** The section for texts, if the code has one. */
  words?: Section;
}

const PARTS =
  /"([^"]*)"|\\(.)|_.|\*.|\[([^\]]*)\]|(General)|(AM\/PM|A\/P)|(E[+-])|(y+|m+|d+|h+|s+|e+|b+|g+)|([0#?])|(\.)|(,)|(%)|(\/)|(@)|(;)|([\s\S])/giy;
const CONDITION = /^(<=|>=|<>|=|<|>)\s*(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)$/i;
const IGNORED =
  /^(black|blue|cyan|green|magenta|red|white|yellow|color ?\d{1,2}|\$-.*|dbnum\d|natnum\d.*)$/i;

/** Excel's own limits on a code. */
const MAX_CODE = 255;
const MAX_SECTIONS = 4;

/** Undefined for a code that is not well formed. */
function parseCode(code: string): Format | undefined {
  if (code.length > MAX_CODE) return;
  // The long date and time of the reader's own locale.
  if (code.startsWith('[$-F800]')) code = 'dddd, mmmm d, yyyy';
  else if (code.startsWith('[$-F400]')) code = 'h:mm:ss AM/PM';

  const sections: Section[] = [{ tokens: [], date: false, text: false }];
  PARTS.lastIndex = 0;
  for (let part = PARTS.exec(code); part; part = PARTS.exec(code)) {
    const section = sections[sections.length - 1]!;
    const [all, quoted, escaped, bracket, general, meridiem, exponent, date] = part;
    const [digit, point, comma, percent, slash, at, end, other] = part.slice(8);
    const add = (kind: Token['kind'], text: string = all) => section.tokens.push({ kind, text });
    if (quoted !== undefined || escaped !== undefined) add('lit', quoted ?? escaped);
    else if (all.startsWith('_') && all.length === 2) add('lit', ' ');
    // A fill character repeats to the width of the cell, which is the grid's business.
    else if (all.startsWith('*') && all.length === 2) continue;
    else if (bracket !== undefined) {
      const condition = CONDITION.exec(bracket);
      if (condition) section.condition = { op: condition[1]!, value: Number(condition[2]) };
      else if (/^(h+|m+|s+)$/i.test(bracket)) add('date');
      else if (bracket.startsWith('$') && !bracket.startsWith('$-')) {
        add('lit', bracket.slice(1).split('-')[0]!);
      } else if (!IGNORED.test(bracket)) return;
    } else if (general) add('general');
    else if (meridiem || date) add('date');
    else if (exponent) add('exp');
    else if (digit) add('digit');
    else if (point) add('point');
    else if (comma) add('comma');
    else if (percent) add('percent');
    else if (slash) add('slash');
    else if (at) add('at');
    else if (end) sections.push({ tokens: [], date: false, text: false });
    else if (other && '"[\\_*'.includes(other)) return;
    else add('lit');
  }
  if (sections.length > MAX_SECTIONS) return;
  for (const section of sections) {
    section.date = section.tokens.some((token) => token.kind === 'date');
    section.text = section.tokens.some((token) => token.kind === 'at');
  }
  const last = sections[sections.length - 1]!;
  const words = last.text || sections.length === MAX_SECTIONS ? sections.pop() : undefined;
  return { numbers: sections, words };
}

const cache = new Map<string, Format | null>();

function formatOf(code: string): Format | undefined {
  let format = cache.get(code);
  if (format === undefined) {
    format = parseCode(code) ?? null;
    if (cache.size >= 10_000) cache.clear();
    cache.set(code, format);
  }
  return format ?? undefined;
}

export const validFormat = (code: string) => !!formatOf(code);

export const isDateCode = (code: string) => !!formatOf(code)?.numbers[0]?.date;

/**
 * The digits of `|n| * 10^places` rounded to a whole number, from the 15 digits a
 * spreadsheet keeps. `mode` 0 rounds half away from zero, 1 away from zero, -1 towards it.
 */
export function roundDigits(n: number, places: number, mode: -1 | 0 | 1 = 0): string {
  if (n === 0) return '0';
  const [mantissa, exponent] = Math.abs(n).toExponential(14).split('e') as [string, string];
  const digits = mantissa.replace('.', '');
  const keep = Number(exponent) + 1 + places;
  if (keep >= digits.length) return digits + '0'.repeat(Math.min(keep - digits.length, 800));
  const kept = keep > 0 ? digits.slice(0, keep) : '';
  const up =
    mode === 1
      ? /[1-9]/.test(digits.slice(Math.max(keep, 0)))
      : mode === 0 && keep >= 0 && digits[keep]! >= '5';
  if (!up) return kept || '0';
  let at = kept.length - 1;
  while (at >= 0 && kept[at] === '9') at--;
  const zeros = '0'.repeat(kept.length - 1 - at);
  return at < 0 ? `1${zeros}` : `${kept.slice(0, at)}${Number(kept[at]) + 1}${zeros}`;
}

/** `|n| * 10^shift` rounded to `places`, as its whole and fraction digits. */
function split(n: number, shift: number, places: number): [whole: string, fraction: string] {
  const all = roundDigits(n, shift + places).padStart(places + 1, '0');
  const at = all.length - places;
  return [all.slice(0, at).replace(/^0+/, ''), all.slice(at)];
}

/**
 * Fills integer placeholders from the right: the leftmost takes what is left over, and
 * literals between them stay where they are.
 */
function fillWhole(tokens: Token[], whole: string, grouped: boolean): string {
  let rest = whole.length;
  let written = 0;
  let out = '';
  const first = tokens.findIndex((token) => token.kind === 'digit');
  const push = (char: string) => {
    if (grouped && written && written % 3 === 0) out = (char === ' ' ? ' ' : ',') + out;
    out = char + out;
    written++;
  };
  for (let i = tokens.length - 1; i >= 0; i--) {
    const { kind, text } = tokens[i]!;
    // A comma ahead of every placeholder is an ordinary character.
    if (kind === 'comma' && i > first) continue;
    if (kind !== 'digit') out = text + out;
    else {
      if (rest) push(whole[--rest]!);
      else if (text === '0') push('0');
      else if (text === '?') push(' ');
      if (i === first) while (rest) push(whole[--rest]!);
    }
  }
  return out;
}

/** Fills the placeholders after the point, where trailing zeros show only under `0`. */
function fillFraction(tokens: Token[], fraction: string): string {
  const used = fraction.replace(/0+$/, '').length;
  let at = 0;
  return tokens
    .map(({ kind, text }) => {
      if (kind !== 'digit') return kind === 'comma' ? '' : text;
      const i = at++;
      if (i < used) return fraction[i]!;
      return text === '0' ? '0' : text === '?' ? ' ' : '';
    })
    .join('');
}

interface Rendered {
  text: string;
  /** Every digit shown is zero, so that no minus sign is needed. */
  zero: boolean;
}

const count = (tokens: Token[], kind: Token['kind']) =>
  tokens.filter((token) => token.kind === kind).length;

function decimal(tokens: Token[], n: number): Rendered {
  const firstDigit = tokens.findIndex((token) => token.kind === 'digit');
  const point = tokens.findIndex((token) => token.kind === 'point');
  const before = point < 0 ? tokens : tokens.slice(0, point);
  const after = point < 0 ? [] : tokens.slice(point + 1);
  const lastDigit = (list: Token[]) => list.map((token) => token.kind).lastIndexOf('digit');

  // Commas right behind the last placeholder, or before the point, divide by a thousand.
  const scaling = new Set<Token>();
  for (const list of [before, tokens]) {
    const last = lastDigit(list);
    for (let i = last + 1; last >= 0 && list[i]?.kind === 'comma'; i++) scaling.add(list[i]!);
  }
  const lastWhole = lastDigit(before);
  const grouped = before.some((t, i) => t.kind === 'comma' && i > firstDigit && i < lastWhole);
  const whole = before.filter((token) => !scaling.has(token));
  const rest = after.filter((token) => !scaling.has(token));

  const places = count(rest, 'digit');
  const shift = 2 * count(tokens, 'percent') - 3 * scaling.size;
  const [digits, fraction] = split(n, shift, places);
  // Without an integer placeholder the whole part still has to show, ahead of the point.
  const lead = count(whole, 'digit') || point < 0 || firstDigit < 0 ? '' : digits;
  let text = fillWhole(whole, digits, grouped) + lead;
  if (point >= 0) text += `.${fillFraction(rest, fraction)}`;
  return { text, zero: firstDigit >= 0 && !digits && !/[1-9]/.test(fraction) };
}

function scientific(tokens: Token[], n: number): Rendered {
  const at = tokens.findIndex((token) => token.kind === 'exp');
  const mantissa = tokens.slice(0, at);
  const point = mantissa.findIndex((token) => token.kind === 'point');
  const whole = point < 0 ? mantissa : mantissa.slice(0, point);
  const rest = point < 0 ? [] : mantissa.slice(point + 1);
  const width = Math.max(count(whole, 'digit'), 1);
  const places = count(rest, 'digit');
  const magnitude = n ? Number(Math.abs(n).toExponential(14).split('e')[1]) : 0;
  let exponent = Math.floor(magnitude / width) * width;
  let parts = split(n, -exponent, places);
  if (parts[0].length > width) parts = split(n, -(exponent += width), places);

  const digits = n ? parts[0] : '0'.repeat(width);
  let text = fillWhole(whole, digits, false);
  if (point >= 0) text += `.${fillFraction(rest, parts[1])}`;
  const tail = tokens.slice(at + 1);
  const zeros = tail.filter((token) => token.text === '0').length;
  const sign = exponent < 0 ? '-' : tokens[at]!.text.endsWith('+') ? '+' : '';
  text += `E${sign}${String(Math.abs(exponent)).padStart(zeros, '0')}`;
  text += tail
    .filter((token) => token.kind !== 'digit')
    .map((token) => token.text)
    .join('');
  return { text, zero: false };
}

/** The closest numerator and denominator with a denominator of at most `most`. */
/** The last fraction of the continued-fraction expansion that fits, which is Excel's choice. */
function closest(x: number, most: number): [number, number] {
  let [top, bottom] = [Math.floor(x), 1];
  let [before, under] = [1, 0];
  let rest = x - top;
  // The expansion of a number ends, or outgrows `most`, within a few dozen steps.
  for (let step = 0; step < 40 && rest > 1e-10; step++) {
    const inverse = 1 / rest;
    const term = Math.floor(inverse + 1e-10);
    const next = [term * top + before, term * bottom + under] as const;
    if (next[1] > most) break;
    [before, under] = [top, bottom];
    [top, bottom] = next;
    rest = inverse - term;
  }
  return [top, bottom];
}

/** `# ??/??`, `?/8` and the like. */
function ratio(tokens: Token[], n: number, slash: number): Rendered {
  let from = slash;
  while (tokens[from - 1]?.kind === 'digit') from--;
  let to = slash + 1;
  while (tokens[to]?.kind === 'digit' || /^\d$/.test(tokens[to]?.text ?? '')) to++;
  const head = tokens.slice(0, from);
  const below = tokens
    .slice(slash + 1, to)
    .map((token) => token.text)
    .join('');
  const fixed = /[1-9]/.test(below) ? Number(below.replace(/[#?]/g, '')) : 0;
  const mixed = head.some((token) => token.kind === 'digit');
  const x = Number(Math.abs(n).toPrecision(15));

  let whole = mixed ? Math.floor(x) : 0;
  const part = Number((x - whole).toPrecision(15));
  const found = fixed
    ? [Math.round(part * fixed), fixed]
    : closest(part, Math.min(10 ** below.length - 1, 9999));
  const bottom = found[1]!;
  let top = found[0]!;
  if (mixed && top === bottom) [whole, top] = [whole + 1, 0];

  const width = slash - from;
  const fraction =
    mixed && !top
      ? ' '.repeat(width + 1 + below.length)
      : `${String(top).padStart(width)}/${String(bottom).padEnd(below.length)}`;
  const digits = whole ? roundDigits(whole, 0) : top ? '' : '0';
  const text = (mixed ? fillWhole(head, digits, false) : literals(head)) + fraction;
  return { text: text + literals(tokens.slice(to)), zero: !mixed && !top };
}

const literals = (tokens: Token[]) =>
  tokens.map((token) => (token.kind === 'digit' ? '' : token.text)).join('');

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Days between the 1900 and 1904 systems. */
export const SHIFT_1904 = 1462;
/** 31 December 9999, the last date there is. */
const LAST_DAY = 2_958_465;

export interface DateParts {
  y: number;
  m: number;
  d: number;
  H: number;
  M: number;
  S: number;
}

/** The date and time a serial number stands for, rounded to `decimals` of a second. */
export function dateParts(
  serial: number,
  date1904 = false,
  decimals = 0,
): (DateParts & { fraction: number; days: number; seconds: number }) | undefined {
  if (!(serial >= 0)) return;
  const unit = 10 ** decimals;
  const ticks = Math.round(serial * 86_400 * unit);
  const whole = Math.floor(ticks / (86_400 * unit));
  const days = date1904 ? whole + SHIFT_1904 : whole;
  if (days > LAST_DAY) return;
  const rest = ticks - whole * 86_400 * unit;
  const seconds = Math.floor(rest / unit);
  // The 1900 system counts a 29 February that year, and a day 0 before 1 January.
  const date = new Date(Date.UTC(1899, 11, days < 60 ? 31 : 30) + days * 86_400_000);
  const [y, m, d] =
    days === 0
      ? [1900, 1, 0]
      : days === 60
        ? [1900, 2, 29]
        : [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()];
  return {
    y,
    m,
    d,
    H: Math.floor(seconds / 3600),
    M: Math.floor(seconds / 60) % 60,
    S: seconds % 60,
    fraction: rest % unit,
    days,
    seconds: whole * 86_400 + seconds,
  };
}

const pad = (n: number, width: number) => String(n).padStart(width, '0');

function dateText(tokens: Token[], serial: number, date1904: boolean): string | undefined {
  // `.000` after seconds asks for a part of a second.
  let decimals = 0;
  tokens.forEach((token, i) => {
    if (token.kind !== 'point') return;
    let n = 0;
    while (tokens[i + 1 + n]?.text === '0') n++;
    decimals = Math.max(decimals, Math.min(n, 3));
  });
  const parts = dateParts(serial, date1904, decimals);
  if (!parts) return;
  const { y, m, d, H, M, S, fraction, days, seconds } = parts;
  const words = tokens.filter((token) => token.kind === 'date');
  const twelve = words.some((token) => token.text.includes('/'));
  const weekday = DAYS[(days + 6) % 7]!;
  let out = '';
  let next = 0;
  for (let i = 0; i < tokens.length; i++) {
    const { kind, text } = tokens[i]!;
    if (kind === 'point' && decimals && tokens[i + 1]?.text === '0') {
      let n = 0;
      while (tokens[i + 1]?.text === '0') [n, i] = [n + 1, i + 1];
      out += `.${pad(fraction, decimals).slice(0, n)}`;
      continue;
    }
    if (kind !== 'date') {
      out += text;
      continue;
    }
    const at = next++;
    const lower = text.toLowerCase();
    const length = text.length;
    if (lower.startsWith('[')) {
      const unit = lower[1] === 'h' ? 3600 : lower[1] === 'm' ? 60 : 1;
      out += pad(Math.floor(seconds / unit), length - 2);
    } else if (lower.includes('/')) {
      const half = text.split('/')[H < 12 ? 0 : 1]!;
      out += length > 3 ? half.toUpperCase() : half;
    } else if (lower[0] === 'y') out += length > 2 ? pad(y, 4) : pad(y % 100, 2);
    else if (lower[0] === 'e') out += pad(y, 4);
    else if (lower[0] === 'b') out += length > 2 ? String(y + 543) : pad((y + 543) % 100, 2);
    else if (lower[0] === 'd') {
      out += length > 3 ? weekday : length === 3 ? weekday.slice(0, 3) : pad(d, length);
    } else if (lower[0] === 'h') out += pad(twelve ? H % 12 || 12 : H, Math.min(length, 2));
    else if (lower[0] === 's') out += pad(S, Math.min(length, 2));
    else if (lower[0] === 'm') {
      // Minutes beside hours or seconds, else the month.
      const minutes =
        length < 3 &&
        (/^\[?h/i.test(words[at - 1]?.text ?? '') || /^\[?s/i.test(words[at + 1]?.text ?? ''));
      const month = MONTHS[m - 1]!;
      if (minutes) out += pad(M, length);
      else if (length < 3) out += pad(m, length);
      else out += length === 3 ? month.slice(0, 3) : length === 5 ? month[0]! : month;
    }
  }
  return out;
}

const holds = (n: number, { op, value }: NonNullable<Section['condition']>) =>
  op === '='
    ? n === value
    : op === '<>'
      ? n !== value
      : op === '<'
        ? n < value
        : op === '>'
          ? n > value
          : op === '<='
            ? n <= value
            : n >= value;

/** The section a number is shown by, and whether it needs a minus sign put in front. */
function choose(sections: Section[], n: number): [Section | undefined, boolean] {
  if (sections.some((section) => section.condition)) {
    const section =
      sections.find(({ condition }) => condition && holds(n, condition)) ??
      sections.find(({ condition }) => !condition);
    // A section that only negative numbers reach writes its own sign.
    const own = section?.condition;
    const negatives = own
      ? ['<', '<=', '='].includes(own.op) && (own.op === '<' ? own.value <= 0 : own.value < 0)
      : sections.some((s) => s.condition?.op === '>=' && s.condition.value === 0);
    return [section, n < 0 && !negatives];
  }
  const [positive, negative, zero] = sections;
  if (!negative) return [positive, n < 0];
  if (n < 0) return [negative, false];
  return [n === 0 && zero ? zero : positive, false];
}

/**
 * `n` as the code shows it. `general` renders `General`. Undefined for a code that is not well
 * formed and for a number that a date code cannot show.
 */
export function formatNumberCode(
  code: string,
  n: number,
  date1904: boolean,
  general: (n: number) => string,
): string | undefined {
  const format = formatOf(code);
  if (!format) return;
  if (!format.numbers.length) return general(n);
  const [section, signed] = choose(format.numbers, n);
  if (!section) return;
  const { tokens } = section;
  if (section.date) return n < 0 ? undefined : dateText(tokens, n, date1904);
  const slash = tokens.findIndex((token) => token.kind === 'slash');
  let out: Rendered;
  if (tokens.some((token) => token.kind === 'general')) {
    const text = tokens.map((t) => (t.kind === 'general' ? general(Math.abs(n)) : t.text));
    out = { text: text.join(''), zero: n === 0 };
  } else if (tokens.some((token) => token.kind === 'exp')) out = scientific(tokens, n);
  else if (slash > 0 && tokens[slash - 1]!.kind === 'digit') out = ratio(tokens, n, slash);
  else out = decimal(tokens, n);
  return signed && !out.zero ? `-${out.text}` : out.text;
}

/** A text as the code shows it: unchanged unless the code has a section for texts. */
export function formatTextCode(code: string, value: string): string {
  const words = formatOf(code)?.words;
  if (!words) return value;
  return words.tokens
    .map(({ kind, text }) => (kind === 'at' ? value : kind === 'lit' ? text : ''))
    .join('');
}
