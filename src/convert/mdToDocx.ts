import {
  AlignmentType,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  LevelFormat,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type ILevelsOptions,
} from 'docx';
import { parseBlocks, taskBox, type Block, type ListBlock, type Span } from './model';
import { externalUrl, MIME, readText, textDirection } from './shared';
import type { Convert } from './registry';

// Lengths are in twips (1/20 pt). A4 with one-inch margins leaves 9026.
const PAGE_WIDTH = 9026;
const LIST_INDENT = 720;
const HANGING = 360;
const QUOTE_INDENT = 567;
/** Word has nine list levels. */
const MAX_LEVEL = 8;
const MONO = 'Courier New';
const SHADING = { fill: 'F2F2F2' };

const HEADINGS = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
];

interface Place {
  /** Number of lists around the block. */
  depth: number;
  quotes: number;
}

type Child = Paragraph | Table;

function levels(ordered: boolean, start = 1): ILevelsOptions[] {
  return Array.from({ length: MAX_LEVEL + 1 }, (_, level) => ({
    level,
    format: ordered ? LevelFormat.DECIMAL : LevelFormat.BULLET,
    text: ordered ? `%${level + 1}.` : '•',
    start,
    alignment: AlignmentType.LEFT,
    style: { paragraph: { indent: { left: LIST_INDENT * (level + 1), hanging: HANGING } } },
  }));
}

function runs(spans: Span[], bold = false) {
  const run = (span: Span, style?: string) =>
    span.text.split('\n').map(
      (text, i) =>
        new TextRun({
          text,
          break: i ? 1 : undefined,
          // `false` would override a style applied later in Word.
          bold: span.bold || bold || undefined,
          italics: span.italic || undefined,
          strike: span.strike || undefined,
          style: span.code ? 'CodeChar' : style,
          rightToLeft: textDirection(text) === 'rtl' || undefined,
        }),
    );
  return spans.flatMap((span): (TextRun | ExternalHyperlink)[] => {
    const link = span.href && externalUrl(span.href);
    if (!link) return run(span);
    return [new ExternalHyperlink({ link, children: run(span, 'Hyperlink') })];
  });
}

const isRtl = (spans: Span[]) =>
  textDirection(spans.map((span) => span.text).join('')) === 'rtl' || undefined;

const leftIndent = ({ depth, quotes }: Place) =>
  depth || quotes ? { left: depth * LIST_INDENT + quotes * QUOTE_INDENT } : undefined;

/** Builds the body; each start number gets one list definition, restarted per list. */
function buildBody(blocks: Block[]) {
  const numbering = new Map([['bullets', levels(false)]]);
  let lists = 0;

  const paragraph = (spans: Span[], place: Place, heading?: number) =>
    new Paragraph({
      heading: heading ? HEADINGS[heading - 1] : undefined,
      style: !heading && place.quotes ? 'Quote' : undefined,
      indent: leftIndent(place),
      bidirectional: isRtl(spans),
      children: runs(spans),
    });

  function list(block: ListBlock, place: Place): Child[] {
    const level = Math.min(place.depth, MAX_LEVEL);
    const reference = block.ordered ? `numbers-${block.start ?? 1}` : 'bullets';
    if (!numbering.has(reference)) numbering.set(reference, levels(true, block.start));
    const instance = block.ordered ? ++lists : undefined;
    const indent = {
      left: LIST_INDENT * (level + 1) + place.quotes * QUOTE_INDENT,
      hanging: HANGING,
    };
    const inside = { ...place, depth: level + 1 };

    return block.items.flatMap((item) => {
      const [first, ...rest] = item.blocks;
      const lead = first?.type === 'paragraph' ? first.spans : [];
      const box = taskBox(item);
      const marked = !box || block.ordered;
      return [
        new Paragraph({
          numbering: marked ? { reference, level, instance } : undefined,
          indent,
          bidirectional: isRtl(lead),
          children: [...(box ? [new TextRun(box)] : []), ...runs(lead)],
        }),
        ...walk(first?.type === 'paragraph' ? rest : item.blocks, inside),
      ];
    });
  }

  function table(rows: Span[][][]) {
    const columns = rows[0].length;
    const width = Math.floor(PAGE_WIDTH / columns);
    const text = rows.flat(2).map((span) => span.text);
    return new Table({
      visuallyRightToLeft: textDirection(text.join('')) === 'rtl' || undefined,
      width: { size: width * columns, type: WidthType.DXA },
      columnWidths: Array<number>(columns).fill(width),
      rows: rows.map(
        (row, i) =>
          new TableRow({
            // Word readers take even `false` for a header row.
            tableHeader: i === 0 || undefined,
            children: row.map(
              (cell) =>
                new TableCell({
                  width: { size: width, type: WidthType.DXA },
                  margins: { left: 100, right: 100 },
                  children: [
                    new Paragraph({ bidirectional: isRtl(cell), children: runs(cell, i === 0) }),
                  ],
                }),
            ),
          }),
      ),
    });
  }

  function walk(children: Block[], place: Place): Child[] {
    return children.flatMap((block, i): Child[] => {
      switch (block.type) {
        case 'heading':
          return [paragraph(block.spans, place, block.level)];
        case 'paragraph':
          return [paragraph(block.spans, place)];
        // One paragraph per line, so that the lines survive a trip back to Markdown.
        case 'code': {
          const lines = block.text
            .split('\n')
            .map((line) => new Paragraph({ style: 'Code', indent: leftIndent(place), text: line }));
          // Without a gap two code blocks would read back as one.
          return children[i + 1]?.type === 'code' ? [...lines, new Paragraph({})] : lines;
        }
        case 'quote':
          return walk(block.blocks, { ...place, quotes: place.quotes + 1 });
        case 'list':
          return list(block, place);
        case 'table':
          // Word joins two tables that touch.
          return children[i + 1]?.type === 'table'
            ? [table(block.rows), new Paragraph({})]
            : [table(block.rows)];
        case 'rule':
          return [new Paragraph({ thematicBreak: true })];
      }
    });
  }

  const children = walk(blocks, { depth: 0, quotes: 0 });
  const config = [...numbering].map(([reference, levels]) => ({ reference, levels }));
  return { children, numbering: config };
}

const mdToDocx: Convert = async (input, name) => {
  const { children, numbering } = buildBody(parseBlocks(await readText(input)));
  const doc = new Document({
    title: name,
    numbering: { config: numbering },
    styles: {
      paragraphStyles: [
        {
          id: 'Code',
          name: 'Code',
          basedOn: 'Normal',
          run: { font: MONO, size: 18 },
          paragraph: { shading: SHADING, spacing: { after: 0 } },
        },
        {
          id: 'Quote',
          name: 'Quote',
          basedOn: 'Normal',
          run: { color: '555555' },
          paragraph: { spacing: { after: 120 } },
        },
      ],
      characterStyles: [
        { id: 'CodeChar', name: 'Code Char', run: { font: MONO, shading: SHADING } },
      ],
      default: {
        document: { run: { font: 'Calibri', size: 22 }, paragraph: { spacing: { after: 120 } } },
      },
    },
    sections: [{ children }],
  });
  return new Blob([await Packer.toBlob(doc)], { type: MIME.docx });
};

export default mdToDocx;
