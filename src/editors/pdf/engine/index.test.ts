// @vitest-environment node
import { PDFDocument } from '@cantoo/pdf-lib';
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
import { readJpeg } from './jpeg';
import { enqueue } from './queue';
import { toPlainText } from './text';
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
        expect(await code(assemble([cut], first))).toBe('unreadable');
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
