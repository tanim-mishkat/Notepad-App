import { Marked, type Token, type Tokens } from 'marked';
import { storable } from '../db/text';
import { capNesting, decodeEntities, externalUrl, MAX_NESTING } from './shared';

// Markdown as a small tree of blocks, built from marked's tokens for the txt, docx and pdf writers.

export interface Span {
  text: string;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  href?: string;
}

export interface ListItem {
  /** Set for task items only. */
  checked?: boolean;
  blocks: Block[];
}

export type ListBlock = { type: 'list'; ordered: boolean; start: number; items: ListItem[] };

export type Block =
  | { type: 'heading'; level: number; spans: Span[] }
  | { type: 'paragraph'; spans: Span[] }
  | { type: 'code'; text: string }
  | { type: 'quote'; blocks: Block[] }
  | ListBlock
  /** The first row is the header. */
  | { type: 'table'; rows: Span[][][] }
  | { type: 'rule' };

type Style = Omit<Span, 'text'>;

const marked = new Marked();

export function parseBlocks(markdown: string): Block[] {
  // Control characters would make an invalid Word file.
  // eslint-disable-next-line no-control-regex
  const invalid = /[\u0001-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;
  return toBlocks(marked.lexer(capNesting(storable(markdown).replace(invalid, ''))));
}

function toBlocks(tokens: Token[], depth = 0): Block[] {
  return tokens.flatMap((token): Block[] => {
    const t = token as Tokens.Generic;
    switch (t.type) {
      case 'heading':
        return [{ type: 'heading', level: t.depth, spans: toSpans(t.tokens ?? []) }];
      case 'paragraph':
      case 'text': {
        const spans = toSpans(t.tokens ?? [{ type: 'text', raw: t.raw, text: t.text }]);
        return spans.length ? [{ type: 'paragraph', spans }] : [];
      }
      case 'code':
        return [{ type: 'code', text: t.text }];
      case 'blockquote': {
        const blocks = toBlocks(t.tokens ?? [], depth + 1);
        return depth < MAX_NESTING ? [{ type: 'quote', blocks }] : blocks;
      }
      case 'list': {
        const list = token as Tokens.List;
        if (depth >= MAX_NESTING) {
          return list.items.flatMap((item) => toBlocks(item.tokens, depth + 1));
        }
        return [
          {
            type: 'list',
            ordered: list.ordered,
            start: list.start === '' ? 1 : list.start,
            items: list.items.map((item) => toItem(item, depth + 1)),
          },
        ];
      }
      case 'table': {
        const table = token as Tokens.Table;
        const rows = [table.header, ...table.rows];
        return [{ type: 'table', rows: rows.map((row) => row.map((c) => toSpans(c.tokens))) }];
      }
      case 'hr':
        return [{ type: 'rule' }];
      // Raw HTML is never interpreted, only shown.
      case 'html':
        return [{ type: 'paragraph', spans: [{ text: t.text.trim() }] }];
      default:
        return [];
    }
  });
}

function toItem(item: Tokens.ListItem, depth: number): ListItem {
  // marked leaves a task with no text yet as a literal "[ ]".
  const empty = /^\[([ xX])\]\s*$/.exec(item.text);
  if (empty) return { checked: empty[1] !== ' ', blocks: [] };
  const checked = item.task ? !!item.checked : undefined;
  return { checked, blocks: toBlocks(item.tokens, depth) };
}

function toSpans(tokens: Token[], style: Style = {}): Span[] {
  return tokens.flatMap((token): Span[] => {
    const t = token as Tokens.Generic;
    switch (t.type) {
      case 'strong':
        return toSpans(t.tokens ?? [], { ...style, bold: true });
      case 'em':
        return toSpans(t.tokens ?? [], { ...style, italic: true });
      case 'del':
        return toSpans(t.tokens ?? [], { ...style, strike: true });
      case 'codespan':
        return [{ ...style, text: t.text, code: true }];
      case 'br':
        return [{ ...style, text: '\n' }];
      case 'link':
        return toSpans(t.tokens ?? [], { ...style, href: decodeEntities(t.href) });
      // Pictures are not embedded yet: their alt text stands in, linked when it is on the web.
      case 'image': {
        const alt = toSpans(t.tokens ?? [])
          .map((span) => span.text)
          .join('');
        // A linked picture goes where the link goes.
        const href = style.href ?? externalUrl(decodeEntities(t.href));
        return [{ ...style, text: alt || '[image]', href }];
      }
      case 'checkbox':
        return [];
      case 'escape':
        return [{ ...style, text: t.text }];
      case 'html':
        return [{ ...style, text: /^<br\s*\/?>$/i.test(t.text) ? '\n' : t.text }];
      default:
        if (t.tokens) return toSpans(t.tokens, style);
        // A line break in the source is only a space.
        return [{ ...style, text: decodeEntities(t.text ?? t.raw).replaceAll('\n', ' ') }];
    }
  });
}

/** Spans as plain text, with each link's address after its text. */
export function spansText(spans: Span[]): string {
  let out = '';
  let label = '';
  spans.forEach((span, i) => {
    out += span.text;
    if (!span.href) return;
    label += span.text;
    if (spans[i + 1]?.href === span.href) return;
    if (span.href !== label && span.href.replace(/^(mailto:|http:\/\/)/, '') !== label) {
      out += ` (${span.href})`;
    }
    label = '';
  });
  return out;
}

/** The words of some blocks, to tell which way they run. */
export const blocksText = (blocks: Block[]): string =>
  blocks
    .map((block) => {
      switch (block.type) {
        case 'heading':
        case 'paragraph':
          return spansText(block.spans);
        case 'code':
          return block.text;
        case 'quote':
          return blocksText(block.blocks);
        case 'list':
          return block.items.map((item) => blocksText(item.blocks)).join('\n');
        case 'table':
          return block.rows.map((row) => row.map(spansText).join(' ')).join('\n');
        case 'rule':
          return '';
      }
    })
    .join('\n');

export const taskBox = (item: ListItem) =>
  item.checked === undefined ? '' : item.checked ? '☑ ' : '☐ ';

export const listMarker = (list: ListBlock, index: number) =>
  list.ordered
    ? `${list.start + index}. ${taskBox(list.items[index])}`
    : taskBox(list.items[index]) || '• ';
