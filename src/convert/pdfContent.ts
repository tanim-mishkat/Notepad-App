import { needsRenderedPages } from './fontCoverage';
import { segment, type LineBlock } from './lineLayout';
import type { Draw } from './lineRender';
import { blocksText, spansText, type Block, type ListBlock, type Span } from './model';
import { externalUrl, textDirection } from './shared';

// The pdfmake document body. Each block is real text, unless the PDF font lacks one of its
// characters: then that block alone is drawn, one image per line so that pages can break.

const TEXT_SIZE = 11;
const CODE_SIZE = 9;
const HEADING_SIZES = [22, 18, 15, 13, 12, 11];
const FILL = '#f2f2f2';
const QUOTE_COLOR = '#555555';
const GAP = [0, 0, 0, 6];
/** Room a heading keeps under itself: two lines of body text at line height 1.2. */
const RESERVE = 30.9375;

type Node = Record<string, unknown>;

interface Place {
  width: number;
  /** Room under a paragraph: less inside lists. */
  spacing: number;
  color?: string;
}

const isRtl = (text: string) => textDirection(text) === 'rtl';

/** The PDF font has no tab. */
const expandTabs = (text: string) => text.replaceAll('\t', '    ');

/**
 * pdfmake takes time with the square of a word's length to cut a very long one, so such a
 * word gets invisible break points first.
 */
const breakable = (text: string) =>
  text.replace(/\S{500,}/g, (word) =>
    segment('grapheme', word)
      .map((character, i) => (i && i % 8 === 0 ? `\u200b${character}` : character))
      .join(''),
  );

/** Courier, the built-in monospace font, only has Western European letters. */
const monoFont = (text: string) => (/^[\n\x20-\x7e\xa0-\xff]*$/.test(text) ? 'Courier' : 'Roboto');

function runs(spans: Span[]): Node[] {
  return spans.map((span) => {
    const link = span.href ? externalUrl(span.href) : undefined;
    const decoration = [...(link ? ['underline'] : []), ...(span.strike ? ['lineThrough'] : [])];
    const font = span.code ? monoFont(span.text) : undefined;
    return {
      // Courier has no zero-width space, and is quick to cut without one.
      text: font === 'Courier' ? span.text : breakable(span.text),
      bold: span.bold,
      italics: span.italic,
      ...(font && { font, background: FILL }),
      ...(link && { link, color: '#1a56b0' }),
      ...(decoration.length > 0 && { decoration }),
    };
  });
}

/** A paragraph, heading or cell: real text, or a stack of line images. */
export function textNode(source: Span[], style: Omit<LineBlock, 'text'>, draw: Draw): Node {
  const spans = source.map((span) => ({ ...span, text: expandTabs(span.text) }));
  if (!needsRenderedPages(spans.map((span) => span.text).join(''))) return { text: runs(spans) };
  // A picture has one link at most, so two different ones are left as written addresses.
  const links = new Set(spans.flatMap((span) => (span.href && externalUrl(span.href)) || []));
  const [link] = links.size === 1 ? links : [];
  const lines = draw({ ...style, text: spansText(spans) });
  return { stack: lines.map((line) => ({ ...line, ...(link && { link }) })) };
}

/** A one-cell table: a filled box, or a quote with a bar where its lines start. */
function box(
  content: Node,
  width: number,
  options: { fill?: string; bar?: 'left' | 'right' },
): Node {
  const barAt = options.bar && (options.bar === 'left' ? 0 : 1);
  return {
    table: {
      widths: [Math.max(width - 16, 60)],
      body: [[{ ...content, fillColor: options.fill }]],
    },
    layout: {
      hLineWidth: () => 0,
      vLineWidth: (i: number) => (i === barAt ? 2 : 0),
      vLineColor: () => '#bbbbbb',
      paddingLeft: () => 8,
      paddingRight: () => 8,
      paddingTop: () => 4,
      paddingBottom: () => 2,
    },
    margin: GAP,
  };
}

const checkbox = (checked: boolean): Node => ({
  width: 9,
  canvas: [
    { type: 'rect', x: 0.5, y: 3, w: 8, h: 8, lineWidth: 0.8 },
    ...(checked
      ? [
          {
            type: 'polyline',
            lineWidth: 1.2,
            points: [
              { x: 2, y: 7 },
              { x: 4, y: 9 },
              { x: 7, y: 5 },
            ],
          },
        ]
      : []),
  ],
});

/** Markers are always real text; a right-to-left item mirrors them to the other side. */
function list(block: ListBlock, place: Place, draw: Draw): Node {
  const numberWidth = 7 * String(block.start + block.items.length).length + 4;
  return {
    stack: block.items.map((item, i) => {
      const markers: Node[] = [];
      if (block.ordered) markers.push({ width: numberWidth, text: `${block.start + i}.` });
      if (item.checked !== undefined) markers.push(checkbox(item.checked));
      else if (!block.ordered) markers.push({ width: 9, text: '•' });
      const used = markers.reduce((sum, marker) => sum + (marker.width as number) + 6, 0);
      const width = Math.max(place.width - used, 60);
      const body = pdfContent(item.blocks, { ...place, width, spacing: 2 }, draw);
      const content = { width, stack: body.length ? body : [{ text: ' ' }] };
      const rtl = isRtl(blocksText(item.blocks));
      return {
        columns: rtl ? [content, ...markers.reverse()] : [...markers, content],
        columnGap: 6,
      };
    }),
    // Items sit close together; the list as a whole is spaced like a paragraph.
    margin: [0, 0, 0, place.spacing - 2],
  };
}

function table(rows: Span[][][], place: Place, draw: Draw): Node {
  const columns = rows[0].length;
  // Fixed widths make long words wrap; automatic ones would push the table off the page.
  // They also keep real and drawn cells in the same columns.
  const width = Math.max((place.width - columns * 9 - 1) / columns, 1);
  const rtl = isRtl(rows[0].map(spansText).join(' '));
  const body = rows.map((row, i) => {
    const bold = i === 0;
    const cells = row.map((spans): Node => {
      const style = { width, size: TEXT_SIZE, bold, color: place.color };
      return { ...textNode(spans, style, draw), bold, ...(rtl && { alignment: 'right' }) };
    });
    return rtl ? cells.reverse() : cells;
  });
  return {
    table: { headerRows: 1, widths: Array<number>(columns).fill(width), body },
    margin: GAP,
  };
}

function node(block: Block, place: Place, draw: Draw): Node {
  const { width, color } = place;
  switch (block.type) {
    case 'heading': {
      const size = HEADING_SIZES[block.level - 1];
      const heading = textNode(block.spans, { width, size, bold: true, color }, draw);
      return { ...heading, fontSize: size, bold: true, margin: [0, 6, 0, 6] };
    }
    case 'paragraph':
      return {
        ...textNode(block.spans, { width, size: TEXT_SIZE, color }, draw),
        margin: [0, 0, 0, place.spacing],
      };
    case 'code': {
      const text = expandTabs(block.text);
      if (needsRenderedPages(text)) {
        const style = { width, size: CODE_SIZE, color, code: true };
        return { stack: draw({ ...style, text }), margin: GAP };
      }
      const font = monoFont(text);
      const code = {
        text: (font === 'Courier' ? text : breakable(text)) || ' ',
        font,
        fontSize: CODE_SIZE,
        preserveLeadingSpaces: true,
        preserveTrailingSpaces: true,
      };
      return box(code, width, { fill: FILL });
    }
    case 'quote': {
      const inside = { ...place, width: Math.max(width - 16, 60), color: QUOTE_COLOR };
      const quote = { stack: pdfContent(block.blocks, inside, draw), color: QUOTE_COLOR };
      return box(quote, width, { bar: isRtl(blocksText(block.blocks)) ? 'right' : 'left' });
    }
    case 'list':
      return list(block, place, draw);
    case 'table':
      return table(block.rows, place, draw);
    case 'rule':
      return {
        canvas: [{ type: 'line', x1: 0, y1: 0, x2: width, y2: 0, lineWidth: 0.5 }],
        margin: [0, 4, 0, 10],
      };
  }
}

/**
 * A heading must not end a page. It stays in one piece with some empty room under it, and the
 * next block moves up into that room. (pdfmake's `pageBreakBefore` lays the whole document
 * out again for every break.)
 */
function keepHeadings(blocks: Block[], nodes: Node[]): Node[] {
  const kept: Node[] = [];
  for (let i = 0; i < nodes.length; i++) {
    let end = i;
    while (blocks[end]?.type === 'heading') end++;
    if (end === i || end === nodes.length) {
      kept.push(nodes[i]);
      continue;
    }
    kept.push({ unbreakable: true, stack: [...nodes.slice(i, end), { text: ' \n ' }] });
    const [left = 0, top = 0, right = 0, bottom = 0] = (nodes[end].margin ?? []) as number[];
    kept.push({ ...nodes[end], margin: [left, top - RESERVE, right, bottom] });
    i = end;
  }
  return kept;
}

export const pdfContent = (blocks: Block[], place: Place, draw: Draw): Node[] =>
  keepHeadings(
    blocks,
    blocks.map((block) => node(block, place, draw)),
  );

/**
 * The body, setting up the canvas only if some block asks for it. A first pass finds that
 * out, so the question and the drawing can never disagree.
 */
export async function buildContent(
  blocks: Block[],
  place: Place,
  createDraw: () => Promise<Draw>,
): Promise<Node[]> {
  let drawing = false;
  const content = pdfContent(blocks, place, () => {
    drawing = true;
    return [];
  });
  return drawing ? pdfContent(blocks, place, await createDraw()) : content;
}
