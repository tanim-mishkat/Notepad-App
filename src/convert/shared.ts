import { decodeText } from '../db/text';

export const MIME = {
  md: 'text/markdown',
  txt: 'text/plain',
  html: 'text/html',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
} as const;

export const readText = async (input: Blob) => decodeText(await input.arrayBuffer());

/** Named entities with consecutive code points, from `first` on. */
const series = (first: number, names: string) =>
  names.split(' ').map((name, i): [string, string] => [name, String.fromCodePoint(first + i)]);

// The Latin-1, Greek, typographic, currency and maths names. Others stay as written.
const ENTITIES = new Map<string, string>([
  ...series(
    0xa0,
    'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg ' +
      'plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest ' +
      'Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute ' +
      'Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc ' +
      'Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ' +
      'ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide ' +
      'oslash ugrave uacute ucirc uuml yacute thorn yuml',
  ),
  ...series(0x391, 'Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi'),
  ...series(0x39f, 'Omicron Pi Rho'),
  ...series(0x3a3, 'Sigma Tau Upsilon Phi Chi Psi Omega'),
  ...series(0x3b1, 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi'),
  ...series(0x3bf, 'omicron pi rho sigmaf sigma tau upsilon phi chi psi omega'),
  ...Object.entries({
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    OElig: 'Œ',
    oelig: 'œ',
    Scaron: 'Š',
    scaron: 'š',
    Yuml: 'Ÿ',
    circ: 'ˆ',
    tilde: '˜',
    ensp: '\u2002',
    emsp: '\u2003',
    thinsp: '\u2009',
    zwnj: '\u200c',
    zwj: '\u200d',
    lrm: '\u200e',
    rlm: '\u200f',
    ndash: '–',
    mdash: '—',
    lsquo: '‘',
    rsquo: '’',
    sbquo: '‚',
    ldquo: '“',
    rdquo: '”',
    bdquo: '„',
    dagger: '†',
    Dagger: '‡',
    bull: '•',
    hellip: '…',
    permil: '‰',
    prime: '′',
    Prime: '″',
    lsaquo: '‹',
    rsaquo: '›',
    frasl: '⁄',
    euro: '€',
    trade: '™',
    larr: '←',
    uarr: '↑',
    rarr: '→',
    darr: '↓',
    harr: '↔',
    lArr: '⇐',
    rArr: '⇒',
    hArr: '⇔',
    forall: '∀',
    part: '∂',
    exist: '∃',
    empty: '∅',
    nabla: '∇',
    isin: '∈',
    notin: '∉',
    prod: '∏',
    sum: '∑',
    minus: '−',
    radic: '√',
    prop: '∝',
    infin: '∞',
    ang: '∠',
    and: '∧',
    or: '∨',
    cap: '∩',
    cup: '∪',
    int: '∫',
    there4: '∴',
    sim: '∼',
    cong: '≅',
    asymp: '≈',
    ne: '≠',
    equiv: '≡',
    le: '≤',
    ge: '≥',
    sub: '⊂',
    sup: '⊃',
    sube: '⊆',
    supe: '⊇',
    oplus: '⊕',
    otimes: '⊗',
    perp: '⊥',
    sdot: '⋅',
    loz: '◊',
    spades: '♠',
    clubs: '♣',
    hearts: '♥',
    diams: '♦',
  }),
]);

/** The character of a numeric entity, never one that a document cannot hold. */
function fromCode(code: number): string {
  // HTML reads 128 to 159 as Windows-1252.
  if (code >= 0x80 && code <= 0x9f) {
    code = new TextDecoder('windows-1252').decode(Uint8Array.of(code)).codePointAt(0)!;
  }
  if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return ' ';
  const unpaired = code >= 0xd800 && code <= 0xdfff;
  return unpaired || (code & 0xfffe) === 0xfffe ? '' : String.fromCodePoint(code);
}

export const decodeEntities = (text: string) =>
  text.replace(/&(#x[\da-f]+|#\d+|[a-z][a-z\d]*);/gi, (entity, name: string) => {
    if (name[0] !== '#') return ENTITIES.get(name) ?? entity;
    const code = Number(name[1].toLowerCase() === 'x' ? `0${name.slice(1)}` : name.slice(1));
    return code <= 0x10ffff ? fromCode(code) : entity;
  });

/** Quotes and lists nested deeper than this are flattened. */
export const MAX_NESTING = 50;

const PREFIX = /^(?:[ \t]*(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t])))+/gm;

/**
 * marked recurses once per marker and overflows the stack on thousands of them. The first
 * marker past the limit is escaped, which makes the rest plain text and loses nothing.
 */
export const capNesting = (markdown: string) =>
  markdown.replace(PREFIX, (prefix) => {
    const markers = prefix.match(/[ \t]*(?:>|[-+*]|\d{1,9}[.)])/g)!;
    if (markers.length <= MAX_NESTING) return prefix;
    const rest = markers.slice(MAX_NESTING).join('');
    return markers.slice(0, MAX_NESTING).join('') + rest.replace(/[>+*.)-]/, '\\$&');
  });

export const escapeHtml = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

/** A link with an allowed scheme or none; `undefined` for `javascript:` and the like. */
export function safeUrl(href: string): string | undefined {
  // Browsers ignore control characters inside a scheme.
  // eslint-disable-next-line no-control-regex
  const url = href.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const scheme = /^([^/?#]*?):/.exec(url)?.[1];
  if (scheme === undefined || /^(https?|mailto|tel)$/i.test(scheme)) return url;
}

/** A link that still works outside the app: exported documents have no base address. */
export const externalUrl = (href: string) =>
  /^(https?|mailto|tel):/i.test(href) ? safeUrl(href) : undefined;

const RTL =
  /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}]/u;

/** Direction of a paragraph, from its first letter. */
export const textDirection = (text: string): 'ltr' | 'rtl' => {
  const letter = /\p{L}/u.exec(text)?.[0];
  return letter && RTL.test(letter) ? 'rtl' : 'ltr';
};

/** A file that could not be converted; the message can be shown as it is. */
export class ConvertError extends Error {
  override name = 'ConvertError';
}
