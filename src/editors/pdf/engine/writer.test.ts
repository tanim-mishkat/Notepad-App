// @vitest-environment node
// What can be rewritten: damaged, encrypted and oversized files.
import { PDFArray, PDFDocument, PDFName } from '@cantoo/pdf-lib';
import pdfMake from 'pdfmake/build/pdfmake';
import courier from 'pdfmake/build/standard-fonts/Courier';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  applyMarks,
  assemble,
  compress,
  extractText,
  fillForm,
  info,
  open,
  readForm,
  resizePages,
  type PdfError,
} from '.';
import { makeDoc, toBlob, useFakeWorker, words } from './fixture';
import { MAX_WRITE_BYTES, readOnlyReason } from './types';
import { lastEnd } from './writer';

beforeAll(async () => {
  await useFakeWorker();
  pdfMake.addFontContainer(courier);
  pdfMake.setUrlAccessPolicy(() => false);
});

const code = (job: Promise<unknown>) =>
  job.then(
    () => 'done',
    (error: PdfError) => error.code,
  );

/** Everything that rewrites a file. */
const writes = (pdf: Blob) => [
  assemble([pdf], [{ source: 0, page: 0 }]),
  resizePages(pdf, 'a4'),
  compress(pdf, { level: 'images' }),
  applyMarks(pdf, []),
  applyMarks(pdf, [], { flatten: true }),
  readForm(pdf),
  fillForm(pdf, {}),
];
const outcomes = async (pdf: Blob) => new Set(await Promise.all(writes(pdf).map(code)));

/** Three pages, saved with a plain table so that bytes can be edited. */
async function plain() {
  const { doc } = await makeDoc([{ text: ['a'] }, { text: ['b'] }, { text: ['c'] }]);
  const bytes = await doc.save({ useObjectStreams: false });
  // A character for each byte: a text decoder would change some.
  return Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
}
const file = (text: string) => toBlob(Uint8Array.from(text, (c) => c.charCodeAt(0)));
const replaced = (text: string, from: string, to: string) => {
  expect(text).toContain(from);
  return text.replaceAll(from, to.padEnd(from.length, ' '));
};

describe('a damaged file', () => {
  it.each([
    ['zeros', '\0'.repeat(20_000)],
    ['a tracking comment', '<!-- tracking -->\n'.repeat(400)],
  ])('is not one for %s after its end', async (_, junk) => {
    const pdf = file((await plain()) + junk);
    expect(await words(await assemble([pdf], [{ source: 0, page: 2 }]))).toEqual(['c']);
  });

  it('is one when an unfinished update follows the end', async () => {
    const pdf = file(`${await plain()}\n99 0 obj\n<< /Type /Page `);
    expect(await code(resizePages(pdf, 'a4'))).toBe('damaged');
    expect((await info(pdf)).pages).toHaveLength(3);
  });

  it('may point at content that is not there, which draws nothing', async () => {
    const { doc } = await makeDoc([{ text: ['a'] }, {}]);
    doc.getPage(1).node.set(PDFName.Contents, doc.context.nextRef());
    const pdf = toBlob(await doc.save({ useObjectStreams: false }));
    expect(await words(await resizePages(pdf, 'a4'))).toEqual(['a', '']);
  });

  it('is one when content was lost along with bytes', async () => {
    const text = await plain();
    // The last page's content stream, cut out of the middle of the file.
    const source = await PDFDocument.load(await file(text).arrayBuffer());
    const contents = String(source.getPage(2).node.normalizedEntries().Contents!.get(1));
    const from = text.indexOf(`\n${contents.replace(' R', ' obj')}\n`);
    expect(from).toBeGreaterThan(0);
    const to = text.indexOf('endobj', from) + 'endobj'.length;
    const pdf = file(text.slice(0, from) + text.slice(to));
    expect(await code(resizePages(pdf, 'a4'))).toBe('damaged');
  });

  it('is one when it holds other pages than its table points at', async () => {
    const text = await plain();
    const source = await PDFDocument.load(await file(text).arrayBuffer());
    // The second page again, narrower: not in the table, so the viewer keeps the first.
    const from = text.indexOf(`\n${String(source.getPage(1).ref).replace(' R', ' obj')}\n`);
    const object = text.slice(from, text.indexOf('endobj', from) + 'endobj'.length);
    const narrower = object.replace(/(\/MediaBox\s*\[\s*\S+\s+\S+\s+)\S+/, '$1111');
    expect(narrower).not.toBe(object);
    const table = text.lastIndexOf('\nxref') + 1;
    const doctored = `${text.slice(0, table)}${narrower}\n${text.slice(table)}`;
    const at = doctored.lastIndexOf('\nxref') + 1;
    const pdf = file(doctored.replace(/startxref\s+\d+/, `startxref\n${at}`));
    expect((await info(pdf)).pages.map((page) => page.width)).toEqual([300, 300, 300]);
    expect(await code(resizePages(pdf, 'a4'))).toBe('damaged');
  });

  it('gives a page listed twice a second object', async () => {
    const { doc } = await makeDoc([{ text: ['a'] }, { text: ['b'] }]);
    const kids = doc.catalog.Pages().lookup(PDFName.of('Kids'), PDFArray);
    kids.push(kids.get(0));
    doc.catalog.Pages().set(PDFName.of('Count'), doc.context.obj(3));
    const pdf = toBlob(await doc.save({ useObjectStreams: false }));
    expect((await info(pdf)).pages).toHaveLength(3);
    const out = await resizePages(pdf, 'a4');
    expect(await words(out)).toEqual(['a', 'b', 'a']);
    const result = await PDFDocument.load(await out.arrayBuffer());
    expect(new Set(result.getPages().map((page) => String(page.ref))).size).toBe(3);
    const marked = await applyMarks(pdf, [
      { type: 'text', page: 2, x: 20, y: 20, text: 'once', size: 12, color: '#000000' },
    ]);
    expect((await words(marked)).map((page) => page.includes('once'))).toEqual([
      false,
      false,
      true,
    ]);
  });

  it('finds the end of a large file of near misses at once', () => {
    const misses = new Uint8Array(40 * 2 ** 20).fill(0x25);
    const start = performance.now();
    expect(lastEnd(misses)).toBe(-1);
    expect(performance.now() - start).toBeLessThan(2000);
    misses.set([0x25, 0x25, 0x45, 0x4f, 0x46], misses.length - 2 ** 20);
    expect(lastEnd(misses)).toBe(misses.length - 2 ** 20);
  });

  it('is put right when only the count is too high', async () => {
    const pdf = file(replaced(await plain(), '/Count 3', '/Count 5'));
    const out = await resizePages(pdf, 'a4');
    expect(await words(out)).toEqual(['a', 'b', 'c']);
    const result = await PDFDocument.load(await out.arrayBuffer());
    expect(String(result.catalog.Pages().get(PDFName.of('Count')))).toBe('3');
  });

  it('is refused when the viewer shows fewer pages than it holds', async () => {
    const pdf = file(replaced(await plain(), '/Count 3', '/Count 1'));
    expect((await info(pdf)).pages).toHaveLength(1);
    const error = await resizePages(pdf, 'a4').catch((error: Error) => error);
    expect(error).toMatchObject({
      code: 'damaged',
      message: "This PDF is damaged and can't be edited",
    });
  });

  it('is put right when its pages do not say they are pages', async () => {
    const pdf = file(replaced(await plain(), '/Type /Page\n', ''));
    const out = await assemble(
      [pdf],
      [2, 0].map((page) => ({ source: 0, page })),
    );
    expect(await words(out)).toEqual(['c', 'a']);
  });
});

describe('readOnly', () => {
  const locked = (userPassword?: string) =>
    pdfMake
      .createPdf({
        content: 'Secret text',
        defaultStyle: { font: 'Courier' },
        userPassword,
        ownerPassword: 'owner',
      })
      .getBlob();

  it.each([['letmein'], [undefined]])(
    'says so of an encrypted file (password %s), as every write does',
    async (password) => {
      const pdf = await locked(password);
      expect((await info(pdf, password)).readOnly).toBe('protected');
      const doc = await open(pdf, password);
      expect(doc.info.readOnly).toBe('protected');
      doc.destroy();
      expect(await outcomes(pdf)).toEqual(new Set(['protected']));
      expect(await code(compress(pdf, { level: 'raster' }))).toBe('protected');
    },
  );

  it('says so of a file over the write cap, as every write does', async () => {
    const { doc } = await makeDoc([{ text: ['big'] }]);
    doc.context.register(doc.context.stream(new Uint8Array(MAX_WRITE_BYTES + 1)));
    const pdf = toBlob(await doc.save({ useObjectStreams: false }));
    expect((await info(pdf)).readOnly).toBe('too-large');
    expect(await outcomes(pdf)).toEqual(new Set(['too-large']));
    expect(await code(compress(pdf, { level: 'raster' }))).toBe('too-large');
    // Still to be viewed.
    expect(await extractText(pdf)).toEqual(['big']);
  });

  it('is not set for a file that can be rewritten', async () => {
    const pdf = file(await plain());
    expect((await info(pdf)).readOnly).toBeUndefined();
    const codes = await outcomes(pdf);
    expect(codes).toEqual(new Set(['done']));
  });

  it('caps writes at 100 MB, and names size before encryption', () => {
    expect(MAX_WRITE_BYTES).toBe(100 * 2 ** 20);
    expect(readOnlyReason(MAX_WRITE_BYTES, false)).toBeUndefined();
    expect(readOnlyReason(MAX_WRITE_BYTES + 1, true)).toBe('too-large');
  });
});

describe('documents open at once', () => {
  const numbered = async (name: string, pages: number) => {
    const { doc } = await makeDoc(
      Array.from({ length: pages }, (_, i) => ({ text: [`${name}${i}`] })),
    );
    return toBlob(await doc.save());
  };

  it('keep all their pages, whatever is opened after them', async () => {
    const [long, one, three] = [
      await numbered('a', 14),
      await numbered('b', 1),
      await numbered('c', 3),
    ];
    const first = await open(long);
    const read = async (doc: typeof first, page: number) =>
      (await doc.text(page)).map((item) => item.text).join('');
    const second = await open(one);
    expect(await read(first, 4)).toBe('a4');
    const third = await open(three);
    expect(await read(first, 13)).toBe('a13');
    expect(await read(third, 2)).toBe('c2');
    expect(await first.links(9)).toEqual([]);
    expect(await read(second, 0)).toBe('b0');
    await info(one);
    expect(await read(first, 7)).toBe('a7');
    // At once, so that their pages are asked for in turn.
    const [a, b, c] = await Promise.all([long, one, three].map((pdf) => extractText(pdf)));
    expect([a.length, b.length, c.length]).toEqual([14, 1, 3]);
    const together = await Promise.all([read(first, 11), read(third, 1), read(second, 0)]);
    expect(together).toEqual(['a11', 'c1', 'b0']);
    second.destroy();
    expect(await read(first, 12)).toBe('a12');
    first.destroy();
    third.destroy();
  });
});
