// Markdown into editor JSON, from `marked`'s tokens. Nothing is dropped: what the
// editor has no node for stays as literal text.
import type { JSONContent } from '@tiptap/core';
import { Lexer, Marked, type Token, type TokenizerObject, type Tokens } from 'marked';
import { capNesting } from '../../convert/shared';

export type Mark = NonNullable<JSONContent['marks']>[number];

// Only `~~` strikes text through: `H~2~O` keeps its tildes.
const strike: TokenizerObject = {
  del: (source) => (source.startsWith('~~') ? false : undefined),
};

// `marked` reads a task with nothing in it as plain brackets.
export function completeTask(item: Tokens.ListItem) {
  const box = /^[-+*][ \t]+(\[([ xX])\])$/.exec(item.raw.trim());
  if (!box) return;
  item.task = true;
  item.checked = box[2] !== ' ';
  item.tokens = [{ type: 'checkbox', raw: box[1]!, checked: item.checked }];
}

/** Markdown as it renders elsewhere. */
export const spec = new Marked({ gfm: true, breaks: false }).use({ tokenizer: strike });

// The reader takes no link definitions: they, and the links naming them, stay as typed.
const marked = new Marked({ gfm: true, breaks: false }).use({
  tokenizer: { ...strike, def: () => undefined },
});
export const lex = (markdown: string) => marked.lexer(markdown);

const BREAK_TAG = /^<br\s*\/?>$/i;
export const BREAK_BLOCK = /^(?:\s*<br\s*\/?>)+\s*$/i;

const ENTITY = /&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/gi;
let entities: HTMLTextAreaElement;
export const decode = (text: string): string =>
  text.includes('&')
    ? text.replace(ENTITY, (entity) => {
        entities ??= document.createElement('textarea');
        entities.innerHTML = entity;
        return entities.value;
      })
    : text;

export const node = (type: string, content?: JSONContent[], attrs?: object): JSONContent => ({
  type,
  ...(attrs && { attrs }),
  ...(content?.length && { content }),
});

const marksKey = (marks?: Mark[]) => JSON.stringify(marks ?? []);

/** Appends text, joining it to a neighbour with the same marks. */
export function pushText(out: JSONContent[], text: string, marks: Mark[]) {
  const previous = out.at(-1);
  if (!text) return;
  if (previous?.text !== undefined && marksKey(previous.marks) === marksKey(marks)) {
    previous.text += text;
  } else out.push({ type: 'text', text, ...(marks.length && { marks }) });
}

const add = (marks: Mark[], mark: Mark) =>
  marks.some(({ type }) => type === mark.type) ? marks : [...marks, mark];

// The newline beside a `<br>` or `\` is not a second break.
function pushBreak(out: JSONContent[]) {
  const previous = out.at(-1);
  if (previous?.text?.endsWith('\n')) previous.text = previous.text.slice(0, -1);
  if (previous?.text === '') out.pop();
  out.push({ type: 'hardBreak' });
}

const STYLES: Record<string, string> = { strong: 'bold', em: 'italic', del: 'strike' };
const isLink = ({ type }: Mark) => type === 'link';
const hasLink = (tokens: Token[]): boolean =>
  tokens.some(
    (token) =>
      token.type === 'link' || ('tokens' in token && !!token.tokens && hasLink(token.tokens)),
  );

function inline(tokens: Token[], marks: Mark[] = [], out: JSONContent[] = []): JSONContent[] {
  for (const token of tokens) {
    const children = 'tokens' in token ? token.tokens : undefined;
    switch (token.type) {
      case 'text': {
        if (children) {
          inline(children, marks, out);
          break;
        }
        const text = decode((token as Tokens.Text).text.replace(/[ \t]*\n[ \t]*/g, '\n'));
        const broke = out.at(-1)?.type === 'hardBreak';
        pushText(out, broke ? text.replace(/^\n/, '') : text, marks);
        break;
      }
      case 'escape':
        pushText(out, (token as Tokens.Escape).text, marks);
        break;
      case 'strong':
      case 'em':
      case 'del':
        inline(children!, add(marks, { type: STYLES[token.type]! }), out);
        break;
      case 'codespan':
        pushText(out, (token as Tokens.Codespan).text, add(marks, { type: 'code' }));
        break;
      case 'br':
        pushBreak(out);
        break;
      case 'link': {
        const { href, title } = token as Tokens.Link;
        const attrs = { href: decode(href), title: title ? decode(title) : null };
        // A link with no text has nothing to hang on, and one inside it would replace it.
        if (!children?.length || hasLink(children)) pushText(out, token.raw, marks);
        else inline(children, add(marks, { type: 'link', attrs }), out);
        break;
      }
      case 'image': {
        const { href, title, text } = token as Tokens.Image;
        const inside = children ? inline(children) : [];
        // A link or image in the description has an address that only the source holds.
        if (inside.some((child) => child.type !== 'text' || child.marks?.some(isLink))) {
          pushText(out, token.raw, marks);
          break;
        }
        const alt = children ? plainText(inside) : decode(text);
        const link = marks.filter(isLink);
        out.push({
          ...node('image', undefined, {
            src: decode(href),
            alt: alt || null,
            title: title ? decode(title) : null,
          }),
          ...(link.length && { marks: link }),
        });
        break;
      }
      default:
        if (BREAK_TAG.test(token.raw)) pushBreak(out);
        else pushText(out, token.raw, marks);
    }
  }
  return out;
}

const plainText = (content: JSONContent[]) => content.map((child) => child.text ?? '').join('');

/** A line of blanks, `&nbsp;` included, is an empty paragraph. */
const paragraph = (content: JSONContent[]) =>
  node(
    'paragraph',
    content.every((child) => child.text !== undefined && !child.marks && !child.text.trim())
      ? []
      : content,
  );

const literal = (raw: string) => paragraph(inline([{ type: 'text', raw, text: raw.trim() }]));

const NUMBER = /^[ \t]*(\d{1,9})[.)]/;

/** Numbers that count up, or all repeat the first, can be written again from the start. */
export function countsUp({ items }: Tokens.List): boolean {
  const numbers = items.map((item) => Number(NUMBER.exec(item.raw)?.[1]));
  const [first = 0] = numbers;
  return numbers.every((n, i) => n === first + i) || numbers.every((n) => n === first);
}

// `marked` leaves a task's box at the head of its item or, in a loose list, of the first
// paragraph. Under a head box it may also copy the box into the words, or take it from the
// wrong paragraph, so those are read again from their text.
const reread = (token: Token): Token =>
  token.type === 'paragraph' || token.type === 'text'
    ? { ...token, tokens: Lexer.lexInline((token as Tokens.Text).text, marked.defaults) }
    : token;

function withoutBox([head, ...rest]: Token[]): Token[] {
  if (head?.type === 'checkbox') return rest.map(reread);
  const { tokens = [] } = head as Tokens.Paragraph;
  return [
    { ...head, tokens: tokens.filter((token) => token.type !== 'checkbox') } as Token,
    ...rest,
  ];
}

/** A box that is not a task's stays at the start of its line, as text. */
function boxed([box, ...rest]: Token[]): Token[] {
  const [next, ...after] = rest.map(reread);
  if (next?.type !== 'text' && next?.type !== 'paragraph') {
    const alone = { type: 'paragraph', raw: box!.raw, text: box!.raw, tokens: [box!] };
    return next ? [alone, next, ...after] : [alone];
  }
  return [{ ...next, tokens: [box!, ...(next as Tokens.Text).tokens!] } as Token, ...after];
}

function lists(list: Tokens.List): JSONContent[] {
  // Its own numbers would be lost, so the list stays as the lines it is.
  if (list.ordered && !countsUp(list)) return list.raw.split(/\n[ \t]*\n/).map(literal);
  const out: JSONContent[] = [];
  for (const item of list.items) {
    completeTask(item);
    const task = item.task && !list.ordered;
    let tokens: Token[] = item.tokens;
    if (task) tokens = withoutBox(tokens);
    else if (tokens[0]?.type === 'checkbox') tokens = boxed(tokens);
    const content = blocks(tokens);
    if (content[0]?.type !== 'paragraph') content.unshift(node('paragraph'));

    const type = list.ordered ? 'orderedList' : task ? 'taskList' : 'bulletList';
    let current = out.at(-1);
    if (current?.type !== type) {
      const start = list.ordered && list.start !== 1 ? { start: list.start } : undefined;
      out.push((current = { ...node(type, undefined, start), content: [] }));
    }
    current.content!.push(
      task ? node('taskItem', content, { checked: !!item.checked }) : node('listItem', content),
    );
  }
  return out;
}

/** The cells of one line of a table, as written. */
export function cellsIn(line: string): string[] {
  const trimmed = line.trim();
  // A pipe after an odd number of backslashes is part of the cell.
  const cells = trimmed.split(/\|(?<=(?<!\\)(?:\\\\)*\|)/);
  if (trimmed.startsWith('|')) cells.shift();
  if (cells.length && !cells.at(-1)!.trim() && trimmed.endsWith('|')) cells.pop();
  return cells;
}

/** The cells of each row below the header, including any that `marked` leaves out. */
export const tableRows = ({ raw }: Tokens.Table) =>
  raw
    .split('\n')
    .slice(2)
    .filter((line) => line.trim())
    .map(cellsIn);

function table(token: Tokens.Table): JSONContent {
  const { header, rows, align } = token;
  const written = tableRows(token);
  const width = written.reduce((most, cells) => Math.max(most, cells.length), header.length);
  const row = (cells: Token[][], type: string) =>
    node(
      'tableRow',
      Array.from({ length: width }, (_, i) =>
        node(type, [paragraph(inline(cells[i] ?? []))], align[i] ? { align: align[i] } : undefined),
      ),
    );
  // `marked` drops what lies beyond the header's columns; the table is widened to hold it.
  const extra = (cell: string) =>
    Lexer.lexInline(cell.trim().replaceAll('\\|', '|'), marked.defaults);
  return node('table', [
    row(
      header.map((cell) => cell.tokens),
      'tableHeader',
    ),
    ...rows.map((cells, i) =>
      row(
        [
          ...cells.map((cell) => cell.tokens),
          ...(written[i]?.slice(header.length) ?? []).map(extra),
        ],
        'tableCell',
      ),
    ),
  ]);
}

export function blocks(tokens: Token[]): JSONContent[] {
  const out: JSONContent[] = [];
  let previous = '';
  for (const token of tokens) {
    const children = 'tokens' in token ? (token.tokens ?? []) : [];
    switch (token.type) {
      case 'space':
        break;
      case 'paragraph':
        out.push(paragraph(inline(children)));
        break;
      case 'text': {
        // Tight list items: lines of one paragraph arrive as separate tokens.
        const content = inline([token]);
        const last = out.at(-1);
        if (previous === 'text' && last?.content) {
          last.content = [...last.content, { type: 'text', text: '\n' }, ...content];
        } else out.push(paragraph(content));
        break;
      }
      case 'heading': {
        const content = inline(children).map((child) =>
          child.type === 'hardBreak' ? { type: 'text', text: ' ' } : child,
        );
        out.push(node('heading', content, { level: (token as Tokens.Heading).depth }));
        break;
      }
      case 'code': {
        const { lang, text } = token as Tokens.Code;
        const content = text ? [{ type: 'text', text }] : [];
        out.push(node('codeBlock', content, { language: lang ? decode(lang) : null }));
        break;
      }
      case 'blockquote': {
        const content = blocks(children);
        out.push(node('blockquote', content.length ? content : [node('paragraph')]));
        break;
      }
      case 'list':
        out.push(...lists(token as Tokens.List));
        break;
      case 'table':
        out.push(table(token as Tokens.Table));
        break;
      case 'hr':
        out.push(node('horizontalRule'));
        break;
      default:
        if (BREAK_BLOCK.test(token.raw)) {
          const breaks = token.raw.match(/<br/gi)!.map(() => ({ type: 'hardBreak' }));
          out.push(node('paragraph', breaks));
        } else out.push(literal(token.raw));
    }
    previous = token.type;
  }
  return out;
}

const BLOCK_END = new Set(['paragraph', 'heading', 'list_item', 'blockquote']);

const CODE_SPAN = /(?<!`)(`+)(?!`)[^\n]*?(?<!`)\1(?!`)/g;
const ESCAPE_OR_CODE = new RegExp(`\\\\.|${CODE_SPAN.source}`, 'g');

// `marked` unescapes brackets in link text before reading it, so go by the source.
function linkText(raw: string) {
  if (!raw.startsWith('[')) return ' ';
  const bare = raw.replace(ESCAPE_OR_CODE, ' ');
  return bare.slice(0, bare.lastIndexOf('](') + 1);
}

/** The text outside code and escapes, where syntax still means something. */
export function prose(tokens: Token[]): string {
  return tokens
    .map((token) => {
      if (['code', 'codespan', 'escape', 'image'].includes(token.type)) return ' ';
      if (token.type === 'link') return linkText(token.raw);
      if (token.type === 'list') return prose((token as Tokens.List).items);
      if (token.type === 'table') {
        const { header, rows } = token as Tokens.Table;
        return [header, ...rows]
          .flat()
          .map((cell) => `${prose(cell.tokens)}\n`)
          .join('');
      }
      const children = 'tokens' in token ? token.tokens : undefined;
      const text = children ? prose(children) : token.raw;
      return BLOCK_END.has(token.type) ? `${text}\n` : text;
    })
    .join('');
}

// Reads the same after escaping, but no longer works elsewhere: footnotes, maths,
// wiki links and callouts.
export const FRAGILE =
  /\[\^[^[\]\s]+\]|\$\$|\$(?=[^\s$])(?=[^$\n]*[\\_^{])[^$\n]*(?<=[^\s$])\$(?!\d)|\[\[[^[\]\n]+\]\]|\[![a-z]+\]/i;

// A line of backticks holding another backtick is a code span, not a fence.
const FENCE = /^([ \t>]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)*)(`{3,}(?=[^`\n]*$)|~{3,})/;
const DELIMITERS = /(?<!\\)([*_~])\1*/g;
const MAX_OPEN = 500;

// `marked` pairs thousands of unclosed delimiters in quadratic time.
function tooDense(chunk: string): boolean {
  const open: Record<string, number> = { '*': 0, _: 0, '~': 0 };
  for (const { 0: run, 1: char, index } of chunk.matchAll(DELIMITERS)) {
    const before = chunk[index - 1] ?? ' ';
    const after = chunk[index + run.length] ?? ' ';
    if (char === '_' && /[\p{L}\p{N}]{2}/u.test(before + after)) continue;
    if (!/\s/.test(before) && open[char!]! > 0) open[char!]!--;
    else if (!/\s/.test(after) && ++open[char!]! > MAX_OPEN) return true;
  }
  return false;
}

/** Delimiter runs of an overloaded paragraph, escaped so that they stay text. */
export const defuse = (markdown: string): string =>
  markdown
    .split(/(\n[ \t]*\n)/)
    .map((chunk) =>
      chunk.length > MAX_OPEN && !FENCE.test(chunk) && tooDense(chunk)
        ? chunk.replace(DELIMITERS, (run) => run.replace(/./g, '\\$&'))
        : chunk,
    )
    .join('');

const CLOSING = /^[ \t>]*(`{3,}|~{3,})[ \t]*\r?$/;

/** Rewrites the lines outside fenced code, and what lies past the fence's column inside. */
function eachLine(
  markdown: string,
  outside: (line: string) => string,
  inside: (code: string) => string,
): string {
  let fence: { column: number; marks: string } | undefined;
  const lines = markdown.split('\n').map((line) => {
    if (!fence) {
      const open = FENCE.exec(line);
      if (open) fence = { column: open[1]!.length, marks: open[2]! };
      return outside(line);
    }
    if (CLOSING.exec(line)?.[1]?.startsWith(fence.marks)) {
      fence = undefined;
      return line;
    }
    return line.slice(0, fence.column) + inside(line.slice(fence.column));
  });
  return lines.join('\n');
}

// `marked` turns tabs inside list items into spaces, and ends a heading or a table at a
// line or paragraph separator. Where no entity can stand for them, each travels as a
// character the text does not use.
export function hold(markdown: string): [string, [string, string][]] {
  const held: [string, string][] = [];
  let code = 0xe000;
  const spare = (character: string) => {
    while (markdown.includes(String.fromCharCode(code))) code++;
    const stand = String.fromCharCode(code++);
    held.push([stand, character]);
    return stand;
  };
  let source = markdown;
  if (source.includes('\t')) {
    const tab = spare('\t');
    source = eachLine(
      source,
      (line) => line.replace(ESCAPE_OR_CODE, (span) => span.replaceAll('\t', tab)),
      (text) => text.replaceAll('\t', tab),
    );
  }
  for (const separator of ['\u2028', '\u2029']) {
    if (source.includes(separator)) source = source.replaceAll(separator, spare(separator));
  }
  return [source, held];
}

/** Puts the held characters back wherever they ended up. */
export function release<T>(value: T, held: [string, string][]): T {
  if (typeof value === 'string') {
    return held.reduce<string>((text, [stand, was]) => text.replaceAll(stand, was), value) as T;
  }
  if (Array.isArray(value)) return value.map((item) => release(item, held)) as T;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, release(item, held)]),
  ) as T;
}

/** The tokens of some Markdown and the editor blocks they make. */
export function readBlocks(markdown: string): { tokens: Token[]; content: JSONContent[] } {
  const [source, held] = hold(capNesting(markdown));
  const tokens = lex(source);
  const content = blocks(tokens);
  return { tokens, content: held.length ? release(content, held) : content };
}

export function readDocument(markdown: string): JSONContent {
  const { content } = readBlocks(defuse(markdown));
  return node('doc', content.length ? content : [node('paragraph')]);
}
