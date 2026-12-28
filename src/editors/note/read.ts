// Markdown into editor JSON, from `marked`'s tokens. Nothing is dropped: what the
// editor has no node for stays as literal text.
import type { JSONContent } from '@tiptap/core';
import { Marked, type Token, type Tokens } from 'marked';

export type Mark = NonNullable<JSONContent['marks']>[number];

const marked = new Marked({ gfm: true, breaks: false });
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
      // A loose task list keeps its box among the words.
      case 'checkbox':
        break;
      case 'link': {
        const { href, title } = token as Tokens.Link;
        const attrs = { href: decode(href), title: title ? decode(title) : null };
        // A link with no text has nothing to hang on.
        if (!children?.length) pushText(out, token.raw, marks);
        else inline(children, add(marks, { type: 'link', attrs }), out);
        break;
      }
      case 'image': {
        const { href, title, text } = token as Tokens.Image;
        const alt = children ? plainText(inline(children)) : decode(text);
        const link = marks.filter(({ type }) => type === 'link');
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

function lists(list: Tokens.List): JSONContent[] {
  const out: JSONContent[] = [];
  for (const item of list.items) {
    const task = item.task && !list.ordered;
    const content = blocks(item.tokens.filter((token) => token.type !== 'checkbox'));
    if (content[0]?.type !== 'paragraph') content.unshift(node('paragraph'));
    // A numbered list has no checkboxes, so the brackets stay as text.
    const box = !task && item.tokens.find((token) => token.type === 'checkbox');
    if (box) content[0] = paragraph([{ type: 'text', text: box.raw }, ...inline(item.tokens)]);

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

function table({ header, rows, align }: Tokens.Table): JSONContent {
  const row = (cells: Tokens.TableCell[], type: string) =>
    node(
      'tableRow',
      cells.map((cell, i) =>
        node(type, [paragraph(inline(cell.tokens))], align[i] ? { align: align[i] } : undefined),
      ),
    );
  return node('table', [row(header, 'tableHeader'), ...rows.map((r) => row(r, 'tableCell'))]);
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
        out.push(node('codeBlock', content, { language: lang || null }));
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

// `marked` turns tabs inside list items into spaces, code included. In code, where no
// entity can stand for them, they travel as a character the text does not use.
function holdTabs(markdown: string): [string, string] {
  if (!markdown.includes('\t')) return [markdown, ''];
  let code = 0xe000;
  while (markdown.includes(String.fromCharCode(code))) code++;
  const held = String.fromCharCode(code);
  let fence: { column: number; marks: string } | undefined;
  const lines = markdown.split('\n').map((line) => {
    if (!fence) {
      const open = FENCE.exec(line);
      if (open) fence = { column: open[1]!.length, marks: open[2]! };
      return line.replace(ESCAPE_OR_CODE, (span) => span.replaceAll('\t', held));
    }
    const end = /^[ \t>]*(`{3,}|~{3,})[ \t]*\r?$/.exec(line)?.[1];
    if (end?.startsWith(fence.marks)) {
      fence = undefined;
      return line;
    }
    return line.slice(0, fence.column) + line.slice(fence.column).replaceAll('\t', held);
  });
  return [lines.join('\n'), held];
}

function releaseTabs(content: JSONContent[], held: string) {
  for (const child of content) {
    if (child.text) child.text = child.text.replaceAll(held, '\t');
    if (child.content) releaseTabs(child.content, held);
  }
}

export function readDocument(markdown: string): JSONContent {
  const [source, held] = holdTabs(defuse(markdown));
  const content = blocks(lex(source));
  if (held) releaseTabs(content, held);
  return node('doc', content.length ? content : [node('paragraph')]);
}
