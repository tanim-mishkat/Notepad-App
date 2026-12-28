// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { EDGE_CASES, FIXTURE } from './fixture';
import { needsRenderedPages } from './fontCoverage';
import type { LineBlock } from './lineLayout';
import { createLineDrawer } from './lineRender';
import mdToPdf from './mdToPdf';
import { parseBlocks } from './model';
import { pdfContent } from './pdfContent';
import { createPdfBlob } from './pdfEngine';

// The canvas needs a real browser: every drawn block is two 1x1 lines here.
const { PIXEL, draw } = vi.hoisted(() => {
  const PIXEL =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpkIQAAAABJRU5ErkJggg==';
  const line = { image: PIXEL, width: 10, height: 15 };
  return { PIXEL, draw: vi.fn((block: LineBlock) => block && [{ ...line }, { ...line }]) };
});
vi.mock('./lineRender', () => ({ createLineDrawer: vi.fn(async () => draw) }));

// Latin-only version of the fixture, for the vector path.
const LATIN = FIXTURE.replace(/^Emoji.*$/m, 'Ünïcode Приве́т Ελλάδα');

const build = async (markdown: string, name = 'note') => {
  const blob = await mdToPdf(new Blob([markdown]), name);
  expect(blob.type).toBe('application/pdf');
  return Buffer.from(await blob.arrayBuffer()).toString('latin1');
};
const pages = (pdf: string) => pdf.match(/\/Type \/Page\b/g)?.length ?? 0;

describe('font coverage', () => {
  it.each([
    'Plain Latin, “quotes” — dashes… €',
    'Żółć déjà vu Đặng Việt',
    'Привет, мир',
    'Καλημέρα κόσμε',
    'two\nlines • ■',
  ])('draws %j with the bundled font', (text) => {
    expect(needsRenderedPages(text)).toBe(false);
  });

  it.each([
    ['Arabic', 'مرحبا'],
    ['Bengali', 'বাংলা'],
    ['Devanagari', 'नमस्ते'],
    ['Chinese', '你好'],
    ['Japanese', 'こんにちは'],
    ['Korean', '안녕'],
    ['Thai', 'สวัสดี'],
    ['Hebrew', 'שלום'],
    ['emoji', '🎉'],
    ['arrows', 'a → b'],
    ['ballot boxes', '☐ ☑'],
  ])('sends %s to rendered pages', (_, text) => {
    expect(needsRenderedPages(`abc ${text}`)).toBe(true);
  });
});

describe('md to pdf', () => {
  it('writes a vector PDF with fonts, links and a title', async () => {
    vi.mocked(createLineDrawer).mockClear();
    const pdf = await build(LATIN, 'My note');
    expect(pdf.startsWith('%PDF-')).toBe(true);
    expect(pdf.length).toBeGreaterThan(10_000);
    expect(pdf).toContain('Roboto');
    expect(pdf).toContain('/BaseFont /Courier');
    expect(pdf).toContain('/URI (https://example.com/a_\\(b\\))');
    expect(pdf).toContain('(My note)');
    expect(pdf).not.toContain('/Subtype /Image');
    expect(createLineDrawer).not.toHaveBeenCalled();
  });

  it('does not draw task lists or a non-Latin address', async () => {
    vi.mocked(createLineDrawer).mockClear();
    await build('- [ ] a\n- [x] b\n\n[link](https://example.com/বাংলা)');
    expect(createLineDrawer).not.toHaveBeenCalled();
  });

  it('adds pages as the note grows', async () => {
    const short = pages(await build('one line'));
    const long = pages(await build('A paragraph.\n\n'.repeat(200)));
    expect(short).toBe(1);
    expect(long).toBeGreaterThan(3);
  });

  it('keeps the rest of a note real text beside a drawn block', async () => {
    const pdf = await build('Vector [link](https://a.example)\n\nمرحبا');
    expect(pdf).toContain('Roboto');
    expect(pdf).toContain('/URI (https://a.example/)');
    expect(pdf).toContain('/Subtype /Image');
    expect(pages(pdf)).toBe(1);
  });

  it('decides on the text as drawn, entities decoded', async () => {
    draw.mockClear();
    await build('a &#8594; b');
    expect(draw).toHaveBeenCalledOnce();
  });

  it.each(Object.entries(EDGE_CASES))(
    'handles %s',
    async (_, markdown) => {
      expect((await build(markdown)).startsWith('%PDF-')).toBe(true);
    },
    20_000,
  );
});

describe('pdf content', () => {
  /** The parts of a pdfmake node these tests read. */
  interface Node {
    text: string & { text: string }[];
    stack: Node[];
    columns: Node[];
    width: number;
    margin: number[];
    alignment?: string;
    canvas?: object[];
    image?: string;
    link?: string;
    unbreakable?: boolean;
    table: { widths: number[]; body: Node[][] };
    layout: { vLineWidth(i: number): number };
  }
  const define = (markdown: string): Node[] => {
    draw.mockClear();
    const place = { width: 480, spacing: 6 };
    return pdfContent(parseBlocks(markdown), place, draw) as unknown as Node[];
  };
  const drawn = (node: Node) => !!node.stack?.every((line: Node) => line.image === PIXEL);
  const asked = () => draw.mock.calls.map(([block]) => block);

  it('draws only the paragraph that needs it, with the same spacing', () => {
    const [first, emoji, last] = define('one\n\ntwo 🎉\n\nthree');
    expect([first, emoji, last].map(drawn)).toEqual([false, true, false]);
    expect(emoji.margin).toEqual(first.margin);
    expect(asked()).toEqual([{ text: 'two 🎉', width: 480, size: 11 }]);
  });

  it('decides each list item on its own, nested ones too, under real markers', () => {
    const [list] = define('1. one\n2. বাংলা\n    - nested\n    - [x] ✓ done');
    const [one, two] = list.stack;
    expect(one.columns[1].stack[0].text).toBeDefined();
    expect(two.columns[0].text).toBe('2.');
    const [text, nested] = two.columns[1].stack;
    expect(drawn(text)).toBe(true);
    expect(nested.stack[0].columns[0].text).toBe('•');
    expect(nested.stack[0].columns[1].stack[0].text).toBeDefined();
    expect(nested.stack[1].columns[0].canvas).toBeDefined();
    expect(drawn(nested.stack[1].columns[1].stack[0])).toBe(true);
    // Each indent narrows the lines drawn inside it.
    const [outer, inner] = asked();
    expect(outer.width).toBe(two.columns[1].width);
    expect(inner.width).toBeLessThan(outer.width);
  });

  it('mirrors the markers and quote bars of right-to-left blocks', () => {
    const [list, quote, latin] = define('- مرحبا\n\n> שלום\n\ntext');
    expect(list.stack[0].columns.at(-1)?.text).toBe('•');
    expect([quote.layout.vLineWidth(0), quote.layout.vLineWidth(1)]).toEqual([0, 2]);
    expect(latin.text).toBeDefined();
    expect(asked().at(-1)).toMatchObject({ text: 'שלום', color: '#555555', width: 464 });
    expect(define('> quoted')[0].layout.vLineWidth(0)).toBe(2);
  });

  it('draws single table cells and keeps the column widths', () => {
    const [vector, mixed] = define(
      '| a | b |\n|---|---|\n| c | d |\n\n| a | b |\n|---|---|\n| 茶 | d |',
    );
    expect(mixed.table.widths).toEqual(vector.table.widths);
    const [header, row] = mixed.table.body;
    expect(header.map(drawn)).toEqual([false, false]);
    expect(row.map(drawn)).toEqual([true, false]);
    expect(asked()).toMatchObject([{ text: '茶', width: mixed.table.widths[0] }]);
  });

  it('mirrors a right-to-left table', () => {
    const [table] = define('| اسم | n |\n|---|---|\n| x | y |');
    const [header, row] = table.table.body;
    expect(drawn(header[1])).toBe(true);
    expect(row.map((cell: Node) => [cell.text[0].text, cell.alignment])).toEqual([
      ['y', 'right'],
      ['x', 'right'],
    ]);
  });

  it('links a drawn block only when it has exactly one address', () => {
    const [one, two] = define(
      '🎉 [a](https://a.example)\n\n🎉 [a](https://a.example) [b](https://b.example)',
    );
    expect(one.stack.map((line: Node) => line.link)).toEqual([
      'https://a.example',
      'https://a.example',
    ]);
    expect(two.stack[0].link).toBeUndefined();
    expect(asked()[0].text).toBe('🎉 a (https://a.example)');
  });

  it('draws a code block and headings with their own style', () => {
    const [kept, code] = define('# Title\n\n## Go 🎉\n\n```\na → b\n```');
    expect(drawn(kept.stack[1])).toBe(true);
    expect(drawn(code)).toBe(true);
    expect(asked()).toMatchObject([
      { size: 18, bold: true },
      { size: 9, code: true, text: 'a → b' },
    ]);
  });

  it('ticks only finished tasks and counts from the start number', () => {
    const [tasks, numbers] = define('- [ ] a\n- [x] b\n\n7. c\n8. d');
    const [open, done] = tasks.stack.map((row) => row.columns[0].canvas!);
    expect(open).toHaveLength(1);
    expect(done).toHaveLength(2);
    expect(numbers.stack.map((row) => row.columns[0].text)).toEqual(['7.', '8.']);
  });

  it('expands tabs in the text, never before the structure is read', () => {
    const [list, , code] = define('-\ta\n\t-\tb\n\ntext\n\n```\n\tx\n```');
    const [, nested] = list.stack[0].columns[1].stack;
    expect(nested.stack[0].columns[1].stack[0].text[0].text).toBe('b');
    expect((code.table.body[0][0].text as string).trimEnd()).toBe('    x');
  });

  it('gives a very long word break points, between whole characters', () => {
    const family = '👨‍👩‍👧';
    const [long, short] = define(`${'é'.repeat(600)}\n\n${'x'.repeat(100)}`);
    expect(long.text[0].text.split('\u200b')).toHaveLength(75);
    expect(short.text[0].text).not.toContain('\u200b');
    draw.mockClear();
    const [code] = define('`' + 'a'.repeat(600) + '`');
    expect(code.text[0].text).not.toContain('\u200b');
    const [drawnWord] = define(family.repeat(600));
    expect(drawn(drawnWord)).toBe(true);
    expect(asked()[0].text.replaceAll('\u200b', '').split(family).join('')).toBe('');
  });
});

/** The page and height pdfmake gave a node. */
const at = (node: unknown) =>
  (node as { positions: { pageNumber: number; top: number }[] }).positions[0];

const createPdf = (content: unknown) =>
  createPdfBlob({
    pageSize: 'A4',
    pageMargins: 56,
    defaultStyle: { fontSize: 11, lineHeight: 1.2 },
    content,
  });

describe('headings', () => {
  const layOut = async (markdown: string) => {
    const content = pdfContent(parseBlocks(markdown), { width: 483, spacing: 6 }, draw);
    await createPdf(content);
    return content;
  };

  it('keeps a heading off the foot of a page, with its text right under it', async () => {
    for (const fillers of [30, 31, 32, 33, 34]) {
      const markdown = `${'Filler.\n\n'.repeat(fillers)}## Heading\n\n${'Text. '.repeat(100)}`;
      const content = await layOut(markdown);
      const [kept, after] = content.slice(-2) as [{ stack: unknown[] }, unknown];
      const [heading, text] = [at(kept.stack[0]), at(after)];
      expect(text.pageNumber).toBe(heading.pageNumber);
      // One line of 18 pt heading and its margin.
      expect(text.top - heading.top).toBeCloseTo(18 * 1.406 + 6, 0);
    }
  });

  it('leaves a heading at the very end as it is', () => {
    const [, last] = pdfContent(parseBlocks('a\n\n## b'), { width: 483, spacing: 6 }, draw);
    expect(last.unbreakable).toBeUndefined();
  });

  it('lays out a long note with many headings in good time', { timeout: 60_000 }, async () => {
    const note = `## Heading\n\n${'Some text under the heading. '.repeat(33)}\n\n`.repeat(400);
    expect(note.length).toBeGreaterThan(380_000);
    const start = performance.now();
    await build(note);
    // Laying the document out again for each page break took many times this.
    expect(performance.now() - start).toBeLessThan(10_000);
  });

  it('cuts a very long unbroken string in good time', { timeout: 60_000 }, async () => {
    const start = performance.now();
    await build('x'.repeat(20_000));
    expect(performance.now() - start).toBeLessThan(6_000);
  });
});
