// @vitest-environment node
import { decodePDFRawStream, PDFDocument, PDFRawStream } from '@cantoo/pdf-lib';
import pdfMake from 'pdfmake/build/pdfmake';
import courier from 'pdfmake/build/standard-fonts/Courier';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  applyMarks,
  assemble,
  compress,
  extractText,
  fillForm,
  imagesToPdf,
  info,
  open,
  PdfError,
  readForm,
  resizePages,
} from '.';
import { convert, targetsFor } from '../../../convert/registry';
import { fakeJpeg, makeDoc, makePdf, png, toBlob, useFakeWorker } from './fixture';
import { readJpeg } from '../../image/engine/jpeg';
import { enqueue } from './queue';
import { inReadingOrder, toPlainText, toTextItems } from './text';
import { MAX_VIEW_BYTES, MAX_WRITE_BYTES, type TextItem } from './types';

beforeAll(async () => {
  await useFakeWorker();
  pdfMake.addFontContainer(courier);
  pdfMake.setUrlAccessPolicy(() => false);
});

const code = (job: Promise<unknown>) =>
  job.then(
    () => 'done',
    (error: PdfError) => (error instanceof PdfError ? error.code : `raw ${String(error)}`),
  );

const first = [{ source: 0, page: 0 }];

/** Every operation on one input. */
const operations = (pdf: Blob) => [
  info(pdf),
  open(pdf),
  extractText(pdf),
  assemble([pdf], first),
  resizePages(pdf, 'a4'),
  compress(pdf, { level: 'images' }),
  applyMarks(pdf, []),
  readForm(pdf),
  fillForm(pdf, {}),
];

describe('bad input', () => {
  it.each([
    ['empty', new Blob([])],
    ['not a PDF', new Blob(['hello world'])],
    ['only a header', new Blob(['%PDF-1.7\nnothing'])],
    ['only an end', new Blob(['%PDF-1.7\n%%EOF'])],
  ])('%s gives a typed error everywhere', async (_, pdf) => {
    const codes = await Promise.all(operations(pdf).map(code));
    expect(new Set(codes)).toEqual(new Set(['unreadable']));
  });

  it('is never rewritten when cut off', async () => {
    const { doc } = await makeDoc([{ text: ['a'] }, { text: ['b'] }, { text: ['c'] }]);
    for (const useObjectStreams of [true, false]) {
      const bytes = await doc.save({ useObjectStreams });
      for (const part of [0.99, 0.9, 0.6, 0.3, 0.05]) {
        const cut = toBlob(bytes.slice(0, Math.floor(bytes.length * part)));
        // `damaged` where the viewer still shows something of it.
        expect(['unreadable', 'damaged']).toContain(await code(assemble([cut], first)));
        // Viewing may recover what is there; if not, it says so.
        expect(['done', 'unreadable']).toContain(await code(info(cut)));
      }
    }
  });

  it('has no pages', async () => {
    const doc = await PDFDocument.create();
    const pdf = toBlob(await doc.save({ addDefaultPage: false }));
    expect(await code(info(pdf))).toBe('unreadable');
    expect(await code(assemble([pdf], first))).not.toBe('done');
  });

  it('is too large', async () => {
    const huge = (size: number) =>
      Object.defineProperty(new Blob(['%PDF-']), 'size', { value: size });
    expect(await code(info(huge(MAX_VIEW_BYTES + 1)))).toBe('too-large');
    expect(await code(assemble([huge(MAX_WRITE_BYTES + 1)], first))).toBe('too-large');
    expect(await code(compress(huge(MAX_WRITE_BYTES + 1), { level: 'raster' }))).toBe('too-large');
  });
});

describe('encrypted input', () => {
  /** Encrypted by pdfkit, not by the library that reads it back. */
  const locked = (userPassword?: string) =>
    pdfMake
      .createPdf({
        content: 'Secret text',
        defaultStyle: { font: 'Courier' },
        userPassword,
        ownerPassword: 'owner',
      })
      .getBlob();

  it('opens with the password, and tells a missing one from a wrong one', async () => {
    const pdf = await locked('letmein');
    expect(await code(info(pdf))).toBe('password');
    expect(await code(info(pdf, 'nope'))).toBe('wrong-password');
    expect(await code(open(pdf))).toBe('password');
    expect((await info(pdf, 'letmein')).encrypted).toBe(true);
    const doc = await open(pdf, 'letmein');
    expect((await doc.text(0)).map((item) => item.text).join('')).toBe('Secret text');
    doc.destroy();
  });

  it.each([['letmein'], [undefined]])('is not rewritten (password %s)', async (password) => {
    const pdf = await locked(password);
    for (const job of [
      assemble([pdf], first),
      resizePages(pdf, 'a4'),
      compress(pdf, { level: 'images' }),
      applyMarks(pdf, []),
      fillForm(pdf, {}),
    ]) {
      expect(await code(job)).toBe('protected');
    }
    expect(await code(compress(pdf, { level: 'raster' }))).toBe('protected');
  });

  it('with no password to open it can still be read', async () => {
    const pdf = await locked();
    expect((await info(pdf)).encrypted).toBe(true);
    expect(await extractText(pdf)).toEqual(['Secret text']);
    expect((await info(await makePdf())).encrypted).toBe(false);
  });
});

describe('queue', () => {
  it('runs one job at a time, in order', async () => {
    const log: string[] = [];
    const job = (name: string) => () =>
      new Promise<string>((resolve) => {
        log.push(`start ${name}`);
        setTimeout(() => {
          log.push(`end ${name}`);
          resolve(name);
        }, 5);
      });
    expect(await Promise.all([enqueue(job('a')), enqueue(job('b'))])).toEqual(['a', 'b']);
    expect(log).toEqual(['start a', 'end a', 'start b', 'end b']);
  });

  it('goes on after a failure and skips what was aborted', async () => {
    const failed = enqueue(() => Promise.reject(new Error('library detail')));
    const controller = new AbortController();
    let ran = false;
    const skipped = enqueue(async () => (ran = true), controller.signal);
    controller.abort();
    await expect(skipped).rejects.toMatchObject({ name: 'AbortError' });
    await expect(failed).rejects.toMatchObject({ name: 'PdfError', code: 'unreadable' });
    expect(await enqueue(async () => 1)).toBe(1);
    expect(ran).toBe(false);
  });

  it('ends an operation between pages', async () => {
    const pdf = await makePdf(Array.from({ length: 200 }, () => ({ text: ['x'] })));
    const pages = Array.from({ length: 200 }, (_, page) => ({ source: 0, page }));
    for (const run of [
      (signal: AbortSignal) => assemble([pdf], pages, signal),
      (signal: AbortSignal) => resizePages(pdf, 'a4', signal),
      (signal: AbortSignal) => extractText(pdf, signal),
    ]) {
      const controller = new AbortController();
      const job = run(controller.signal);
      setTimeout(() => controller.abort(), 10);
      await expect(job).rejects.toMatchObject({ name: 'AbortError' });
    }
    // The queue is free again.
    expect((await assemble([pdf], first)).size).toBeGreaterThan(0);
    const aborted = AbortSignal.abort();
    await expect(assemble([pdf], first, aborted)).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('text', () => {
  const run = (text: string, x: number, y: number, extra: Partial<TextItem> = {}): TextItem => ({
    text,
    x,
    y,
    width: text.length * 6,
    height: 12,
    angle: 0,
    dir: 'ltr',
    endOfLine: false,
    ...extra,
  });

  it('joins lines into paragraphs, in the order of the page', () => {
    const items = [
      // The footer is written first, as headers and footers often are.
      run('Footer', 40, 700),
      run('First', 40, 100),
      run('line', 80, 100),
      run('second line', 40, 116),
      run('New paragraph', 40, 150),
    ];
    expect(toPlainText(items)).toBe('First line\nsecond line\n\nNew paragraph\n\nFooter');
  });

  it('keeps columns apart, in the order of the file', () => {
    const items = [
      run('left one', 40, 100),
      run('left two', 40, 114),
      run('right one', 300, 100),
      run('right two', 300, 114),
    ];
    expect(toPlainText(items)).toBe('left one\nleft two\n\nright one\nright two');
  });

  it('reads one string a page from a real document', async () => {
    const pdf = await pdfMake
      .createPdf({
        defaultStyle: { font: 'Courier' },
        content: [
          { text: 'Title', fontSize: 20, margin: [0, 0, 0, 10] },
          { text: 'One paragraph on one line.', margin: [0, 0, 0, 10] },
          'Another\nwith two lines.',
          { text: 'Second page', pageBreak: 'before' },
        ],
      })
      .getBlob();
    expect(await extractText(pdf)).toEqual([
      'Title\n\nOne paragraph on one line.\n\nAnother\nwith two lines.',
      'Second page',
    ]);
  });
});

describe('converters', () => {
  const file = async (blob: Blob | Promise<Blob>, name: string) => new File([await blob], name);

  it('lists their targets', () => {
    expect(targetsFor('pdf')).toEqual(['txt', 'md']);
    expect(targetsFor('jpg')).toEqual(['png', 'webp', 'avif', 'pdf']);
    for (const from of ['png', 'webp', 'avif', 'gif', 'bmp', 'svg', 'heic', 'heif']) {
      expect(targetsFor(from)).toContain('pdf');
    }
  });

  it('turns a PDF into text and Markdown', async () => {
    const pdf = await makePdf([{ text: ['# not a heading', 'a *b*'] }, {}, { text: ['1. end'] }]);
    const txt = await convert(await file(pdf, 'scan.PDF'), 'txt');
    expect([txt.name, txt.type]).toEqual(['scan.txt', 'text/plain']);
    expect(await txt.text()).toBe('# not a heading\na *b*\n\n1. end\n');
    const md = await convert(await file(pdf, 'scan.pdf'), 'md');
    expect([md.name, md.type]).toEqual(['scan.md', 'text/markdown']);
    expect(await md.text()).toBe('\\# not a heading\na \\*b\\*\n\n---\n\n1\\. end\n');
  });

  it('says when a PDF has no text', async () => {
    await expect(convert(await file(makePdf(), 'a.pdf'), 'txt')).rejects.toMatchObject({
      code: 'no-text',
    });
  });

  it('turns a picture into a PDF page of its size', async () => {
    const out = await convert(await file(png(40, 20), 'photo.PNG'), 'pdf');
    expect([out.name, out.type]).toEqual(['photo.pdf', 'application/pdf']);
    expect((await info(out)).pages).toEqual([{ width: 40, height: 20, rotation: 0 }]);
  });
});

describe('imagesToPdf', () => {
  it('sizes pages to the pictures, turned as EXIF says, without their EXIF', async () => {
    const out = await imagesToPdf([fakeJpeg(400, 300, 6, 100), await png(50, 80)], { page: 'fit' });
    expect((await info(out)).pages.map((page) => [page.width, page.height])).toEqual([
      [300, 400],
      [50, 80],
    ]);
    expect(await out.text()).not.toContain('SECRETPLACE');
  });

  it('fits pictures inside the margins of paper turned their way', async () => {
    const out = await imagesToPdf([fakeJpeg(400, 300), fakeJpeg(300, 400)], {
      page: 'letter',
      margin: 36,
    });
    expect((await info(out)).pages.map((page) => [page.width, page.height])).toEqual([
      [792, 612],
      [612, 792],
    ]);
    const content = await PDFDocument.load(await out.arrayBuffer());
    expect(content.getPageCount()).toBe(2);
  });

  it('adds the margin around a fitted picture', async () => {
    const out = await imagesToPdf([fakeJpeg(100, 50)], { page: 'fit', margin: 10 });
    expect((await info(out)).pages[0]).toMatchObject({ width: 120, height: 70 });
  });

  it('refuses nothing, nonsense and broken pictures', async () => {
    expect(await code(imagesToPdf([], { page: 'a4' }))).toBe('empty');
    expect(await code(imagesToPdf([fakeJpeg(4, 4)], { page: 'a4', margin: -1 }))).toBe('invalid');
    expect(await code(imagesToPdf([fakeJpeg(4, 4)], { page: 'a4', margin: 500 }))).toBe('invalid');
    expect(await code(imagesToPdf([new Blob(['text'])], { page: 'a4' }))).toBe('bad-image');
    const cut = fakeJpeg(4, 4).slice(0, 60);
    expect(await code(imagesToPdf([cut], { page: 'a4' }))).toBe('bad-image');
    const half = (await png(8, 8)).slice(0, 40);
    expect(await code(imagesToPdf([half], { page: 'a4' }))).toBe('bad-image');
  });
});

describe('readJpeg', () => {
  it('takes a split colour profile out, in order', async () => {
    const plain = new Uint8Array(await fakeJpeg(8, 8).arrayBuffer());
    const chunk = (n: number, data: number[]) => {
      const body = [...[...'ICC_PROFILE\0'].map((c) => c.charCodeAt(0)), n, 2, ...data];
      return [0xff, 0xe2, 0, body.length + 2, ...body];
    };
    const source = new Uint8Array([
      ...plain.subarray(0, 2),
      ...chunk(1, [1, 2]),
      ...chunk(2, [3, 4]),
      ...plain.subarray(2),
    ]);
    const jpeg = readJpeg(source)!;
    expect([...jpeg.profile!]).toEqual([1, 2, 3, 4]);
    expect(jpeg.bytes).toEqual(readJpeg(plain)!.bytes);
  });

  it('keeps the picture and drops the rest', async () => {
    const source = new Uint8Array(await fakeJpeg(40, 30, 8, 50).arrayBuffer());
    const jpeg = readJpeg(source)!;
    expect(jpeg).toMatchObject({ width: 40, height: 30, components: 3, orientation: 8 });
    expect([...jpeg.bytes.slice(-4)]).toEqual([0xff, 0x00, 0x34, 0xff, 0xd9].slice(1));
    expect(jpeg.bytes.length).toBeLessThan(source.length - 50);
    expect(readJpeg(source.slice(0, -52))).toBeNull();
  });
});

describe('compress', () => {
  it('packs the objects, and gives the file back when that is no gain', async () => {
    const { doc } = await makeDoc(Array.from({ length: 20 }, () => ({})));
    const loose = toBlob(await doc.save({ useObjectStreams: false }));
    const result = await compress(loose, { level: 'images' });
    expect(result.changed).toBe(true);
    expect(result.blob.size).toBeLessThan(loose.size);
    const again = await compress(result.blob, { level: 'images' });
    expect(again).toEqual({ blob: result.blob, changed: false });
  });

  it('refuses options that are not ones', async () => {
    const pdf = await makePdf();
    for (const options of [{ quality: 2 }, { maxDpi: 0 }]) {
      expect(await code(compress(pdf, { level: 'images', ...options }))).toBe('invalid');
    }
  });
});

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));

/** `fakeJpeg` with more segments at its start. */
async function withSegments(segments: [marker: number, data: number[]][]) {
  const plain = new Uint8Array(await fakeJpeg(8, 8).arrayBuffer());
  return new Blob([
    plain.subarray(0, 2),
    ...segments.map(
      ([marker, data]) => new Uint8Array([0xff, marker, 0, data.length + 2, ...data]),
    ),
    plain.subarray(2),
  ]);
}

describe('private data in a photo', () => {
  const planted = (what: string) => ascii(`${what}SECRETPLACE`);
  const jfif = [...ascii('JFIF\0'), 1, 2, 1, 0, 72, 0, 72];
  const adobe = [...ascii('Adobe'), 0, 100, 0, 0, 0, 0, 1];

  it('stays behind, whichever segment holds it', async () => {
    const others = Array.from({ length: 15 }, (_, i): [number, number[]] => [
      0xe1 + i,
      planted(`APP${i + 1} `),
    ]).filter(([marker]) => marker !== 0xee);
    const jpeg = await withSegments([
      // A 1x1 thumbnail inside JFIF itself, and one in its extension.
      [0xe0, [...jfif, 1, 1, ...planted('')]],
      [0xe0, planted('JFXX\0')],
      [0xe0, planted('APP0 ')],
      ...others,
      [0xee, [...adobe, ...planted('')]],
      [0xfe, planted('comment ')],
      [0xf0, planted('JPG0 ')],
    ]);
    const out = await imagesToPdf([jpeg], { page: 'fit' });
    const text = new TextDecoder('latin1').decode(await out.arrayBuffer());
    expect(text).not.toContain('SECRETPLACE');
    // What says how to read the colours stays.
    expect(text).toContain('JFIF');
    expect(text).toContain('Adobe');
  });

  it('tells how a JPEG is coded', async () => {
    for (const marker of [0xc0, 0xc2, 0xc3, 0xc9]) {
      const bytes = new Uint8Array(await fakeJpeg(8, 8).arrayBuffer());
      bytes[bytes.findIndex((byte, i) => byte === 0xc0 && bytes[i - 1] === 0xff)] = marker;
      expect(readJpeg(bytes)?.frame).toBe(marker - 0xc0);
    }
  });

  // Where a PDF's picture space, 0 to 1 each way, goes on an upright 40x20 photo.
  it.each([
    [1, [40, 0, 0, 20, 0, 0]],
    [2, [-40, 0, 0, 20, 40, 0]],
    [3, [-40, 0, 0, -20, 40, 20]],
    [4, [40, 0, 0, -20, 0, 20]],
    [5, [0, -40, -20, 0, 20, 40]],
    [6, [0, -40, 20, 0, 0, 40]],
    [7, [0, 40, 20, 0, 0, 0]],
    [8, [0, 40, -20, 0, 20, 0]],
  ])('is turned as EXIF orientation %i says', async (orientation, matrix) => {
    const out = await imagesToPdf([fakeJpeg(40, 20, orientation)], { page: 'fit' });
    const sideways = orientation > 4;
    expect((await info(out)).pages[0]).toMatchObject({
      width: sideways ? 20 : 40,
      height: sideways ? 40 : 20,
    });
    const page = (await PDFDocument.load(await out.arrayBuffer())).getPage(0);
    const streams = page.node.normalizedEntries().Contents!.asArray();
    const drawn = streams
      .map((ref) => page.doc.context.lookup(ref) as PDFRawStream)
      .filter((stream) => stream instanceof PDFRawStream)
      .map((stream) => new TextDecoder().decode(decodePDFRawStream(stream).decode()))
      .join('\n');
    expect(drawn).toContain(`${matrix.join(' ')} cm`);
  });
});

describe('characters', () => {
  const read = (...strings: string[]) => {
    const items: TextItem[] = [];
    const raw = strings.map((str) => ({ str, width: 10, transform: [10, 0, 0, 10, 0, 0] }));
    toTextItems(raw, {}, [1, 0, 0, -1, 0, 100], 1, items);
    return items.map((item) => item.text);
  };

  it('drops control characters', () => {
    expect(read('nul\0in\x07side\x7f\x9f', 'a\tb', '\x01', '\ufeffc')).toEqual([
      'nulinside',
      'a b',
      'c',
    ]);
  });

  it('gives ligatures, Arabic forms and radicals as the usual characters', () => {
    expect(read('o\ufb03ce \ufb02at', '\ufe8d\ufefb', '\ufb50', '\u2f00\u2ef3')).toEqual([
      'office flat',
      '\u0627\u0644\u0627',
      '\u0671',
      '\u4e00\u9f9f',
    ]);
    // Other compatibility characters keep their meaning.
    expect(read('x\u00b2 \u2460 \uff21')).toEqual(['x\u00b2 \u2460 \uff21']);
  });

  it.each([
    ['\u05e9\u05dc\u05d5\u05dd', '2024'],
    ['\u05d0', '1.5'],
  ])('reads a right-to-left line ending in a number from the right', (word, number) => {
    const run = (text: string, x: number, dir: 'ltr' | 'rtl'): TextItem => ({
      text,
      x,
      y: 100,
      width: 30,
      height: 12,
      angle: 0,
      dir,
      endOfLine: false,
    });
    expect(toPlainText([run(word, 100, 'rtl'), run(number, 40, 'ltr')])).toBe(`${word} ${number}`);
  });

  it('leaves bare addresses alone in Markdown', async () => {
    const pdf = await makePdf([{ text: ['see https://a.test/b_c_d, www.a.test/e_f and g_h'] }]);
    const md = await convert(new File([pdf], 'a.pdf'), 'md');
    expect(await md.text()).toBe('see https://a.test/b_c_d, www.a.test/e_f and g\\_h\n');
  });
});

describe('right-to-left lines', () => {
  /** Runs as a file shows them, from the left, each as wide as its characters. */
  const shown = (...texts: string[]) => {
    let x = 0;
    return texts.map((text): TextItem => {
      const width = text.length * 6;
      const item: TextItem = {
        text,
        x,
        y: 100,
        width,
        height: 12,
        angle: 0,
        dir: /[\u0590-\u06FF]/.test(text) ? 'rtl' : 'ltr',
        endOfLine: false,
      };
      x += width;
      return item;
    });
  };
  const read = (items: TextItem[]) =>
    inReadingOrder(items)
      .map((item) => item.text)
      .join('');
  /** Right-to-left characters as they lie on the page: the last one leftmost. */
  const glyphs = (word: string) => [...word].reverse();

  const inCairo = 'في القاهرة';
  const weather = 'מזג האוויר';

  it.each([
    ['one item a glyph', [...glyphs(inCairo)], inCairo],
    ['one item a word', ['.', 'האוויר', ' ', 'מזג'], `${weather}.`],
    ['a number at its end', ['2024', ' ', 'שלום'], 'שלום 2024'],
    ['a number range', ['.', '2019', '-', '2020', ' ', 'שנים'], 'שנים 2019-2020.'],
    [
      'an address longer than its words',
      ['https', '://', 'example', '.', 'com', '/', 'path', ' ', 'ראה'],
      'ראה https://example.com/path',
    ],
    [
      'one Arabic word in English',
      ['the ', 'word ', ...glyphs('قلم'), ' means pen'],
      'the word قلم means pen',
    ],
    [
      'two Hebrew words and a number in English',
      ['say ', 'ב', ' ', '12', ' ', 'א', ' now'],
      'say א 12 ב now',
    ],
    ['two numbers apart', ['2020', ' ', '-', ' ', '2019', ' ', 'שנים'], 'שנים 2019 - 2020'],
    [
      'a range drawn end first, in one run',
      ['2020-2019', ' ', ...glyphs(inCairo)],
      `${inCairo} 2019-2020`,
    ],
    ['a range in Hebrew, as drawn', ['2019-2020', ' ', 'בשנים'], 'בשנים 2019-2020'],
    [
      'a range drawn end first, in pieces',
      ['2020', '-', '2019', ' ', ...glyphs(inCairo)],
      `${inCairo} 2019-2020`,
    ],
    ['a stop in one run with a number', ['.1,000', ' ', 'מתוך'], 'מתוך 1,000.'],
    ['mirrored brackets', ['.', '(', 'בקיץ', ')', ' ', 'אתמול'], 'אתמול (בקיץ).'],
    ['a percentage in Arabic', ['%', '12.5', ' ', ...glyphs('من')], 'من 12.5%'],
  ])('reads %s', (_, visual, logical) => {
    const items = shown(...visual);
    expect(read(items)).toBe(logical);
    expect(toPlainText(inReadingOrder(items))).toBe(logical);
    // Every run keeps its own place.
    expect(new Set(inReadingOrder(items).map((item) => item.x))).toEqual(
      new Set(items.map((item) => item.x)),
    );
  });

  it('keeps lines in their order, each ending where it now ends', () => {
    const first = shown('ב', ' ', 'א');
    first[2].endOfLine = true;
    const second = shown('ד', ' ', 'ג').map((item) => ({ ...item, y: 130 }));
    const items = inReadingOrder([...first, ...second]);
    expect(items.map((item) => item.text).join('')).toBe('א בג ד');
    expect(items.map((item) => item.endOfLine)).toEqual([false, false, true, false, false, false]);
  });

  /** The text of the first of these lines, on a page with the rest. */
  const readOnPage = (...lines: string[][]) => {
    const items = lines.flatMap((texts, row) => {
      const line = shown(...texts).map((item) => ({ ...item, y: 100 + 30 * row }));
      line.at(-1)!.endOfLine = true;
      return line;
    });
    const ordered = inReadingOrder(items);
    const end = ordered.findIndex((item) => item.endOfLine);
    return ordered
      .slice(0, end + 1)
      .map((item) => item.text)
      .join('');
  };
  const english = ['The rest of this page is written in English, at some length.'];
  const hebrew = ['המשך', ' ', 'העמוד', ' ', 'כתוב', ' ', 'בעברית', ' ', 'באריכות'];
  const city = ['עיר', ' ', 'היא', ' ', 'ירושלים'];

  it.each([
    [
      'a Hebrew sentence in an English one',
      english,
      ['He wrote ', ...city, ' here'],
      'He wrote ירושלים היא עיר here',
    ],
    ['an English line with one Hebrew letter', english, ['Excel ', 'ו', ' Word'], 'Excel ו Word'],
    ['the same letter in a Hebrew page', hebrew, ['Word', ' ', 'ו', ' ', 'Excel'], 'Excel ו Word'],
    [
      'Latin words on a Hebrew page',
      hebrew,
      ['סוף', ' ', 'New York', ' ', 'עיר'],
      'עיר New York סוף',
    ],
    ['a Hebrew line on an English page', english, city, 'ירושלים היא עיר'],
    ['an English line on a Hebrew page', hebrew, ['Hello', ' ', 'world'], 'Hello world'],
  ])('reads %s', (_, rest, line, logical) => {
    expect(readOnPage(line, rest)).toBe(logical);
  });

  it('does not let web addresses decide the page', () => {
    const address = ['https://example.com/a/very/long/address/of/a/page'];
    expect(readOnPage(['ב', ' ', 'א'], address, address)).toBe('א ב');
  });

  it('gives a space to a gap without one', () => {
    const items = shown('ב', 'א').map((item, i) => ({ ...item, x: i * 30 }));
    expect(toPlainText(inReadingOrder(items))).toBe('א ב');
  });

  it('leaves other lines as the file has them', () => {
    const items = shown('Hello', ' ', 'world', '2024').reverse();
    expect(inReadingOrder(items)).toEqual(items);
  });

  it('works along a turned line', () => {
    const items = shown('ב', ' ', 'א').map((item) => ({ ...item, x: 100, y: item.x, angle: 90 }));
    expect(read(items)).toBe('א ב');
  });
});

describe('large input', () => {
  it('takes a stroke of 70,000 points and thousands of highlights', async () => {
    const stroke = Array.from({ length: 70_000 }, (_, i): [number, number] => [
      i % 300,
      (i / 300) % 400,
    ]);
    const rects = Array.from({ length: 40_000 }, () => ({ x: 1, y: 1, width: 5, height: 5 }));
    const out = await applyMarks(await makePdf(), [
      { type: 'ink', page: 0, points: [stroke], width: 1, color: '#000000' },
      { type: 'highlight', page: 0, rects, color: '#ffff00' },
    ]);
    expect((await info(out)).pages).toHaveLength(1);
  });
});

describe('a file from another writer', () => {
  const made = () =>
    pdfMake
      .createPdf({
        content: [
          { text: 'first page', pageBreak: 'after' },
          { text: 'a link', link: 'https://example.com/', pageBreak: 'after' },
          { text: 'third page' },
        ],
        defaultStyle: { font: 'Courier' },
      })
      .getBlob();

  it('is read, reordered, resized and marked', async () => {
    const pdf = await made();
    const order = [2, 0, 1].map((page) => ({ source: 0, page }));
    const reordered = await assemble([pdf], order);
    expect(await extractText(reordered)).toEqual(['third page', 'first page', 'a link']);
    const doc = await open(await resizePages(reordered, 'letter'));
    // pdfmake gives each run of the text a link of its own.
    const urls = (await doc.links(2)).map((link) => link.url);
    expect(new Set(urls)).toEqual(new Set(['https://example.com/']));
    doc.destroy();
    const marked = await applyMarks(reordered, [
      { type: 'text', page: 1, x: 100, y: 300, text: 'added', size: 12, color: '#000000' },
    ]);
    expect((await extractText(marked))[1]).toBe('first page\n\nadded');
  });
});
