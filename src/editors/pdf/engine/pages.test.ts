// @vitest-environment node
import { PDFDocument, PDFName } from '@cantoo/pdf-lib';
import { beforeAll, describe, expect, it } from 'vitest';
import { assemble, info, open, readForm, resizePages } from '.';
import { addLink, addWebLink, makeDoc, makePdf, toBlob, useFakeWorker, words } from './fixture';
import type { Rotation } from './types';

beforeAll(useFakeWorker);

const load = async (pdf: Blob) => PDFDocument.load(await pdf.arrayBuffer());
const sizes = async (pdf: Blob) => (await info(pdf)).pages;
const all = (source: number, count: number) =>
  Array.from({ length: count }, (_, page) => ({ source, page }));

const abc = () => makePdf([{ text: ['a'] }, { text: ['b'] }, { text: ['c'] }]);

describe('assemble', () => {
  it('reorders, drops and repeats pages', async () => {
    const pdf = await abc();
    const out = await assemble(
      [pdf],
      [2, 0, 2].map((page) => ({ source: 0, page })),
    );
    expect(await words(out)).toEqual(['c', 'a', 'c']);
    expect(out.type).toBe('application/pdf');
  });

  it('adds the rotation asked for to the page own', async () => {
    const pdf = await makePdf([{ rotate: 90 }, { rotate: 270 }, {}]);
    const out = await assemble(
      [pdf],
      [
        { source: 0, page: 0, rotate: 90 },
        { source: 0, page: 1, rotate: 180 },
        { source: 0, page: 2, rotate: 270 },
        { source: 0, page: 0 },
      ],
    );
    expect((await sizes(out)).map((page) => [page.rotation, page.width])).toEqual([
      [180, 300],
      [90, 400],
      [270, 400],
      [90, 400],
    ]);
  });

  it('merges documents and keeps each page size', async () => {
    const one = await makePdf([{ width: 100, height: 200, text: ['one'] }]);
    const two = await makePdf([{ width: 500, height: 300, text: ['two'] }]);
    const out = await assemble([one, two], [...all(1, 1), ...all(0, 1)]);
    expect(await words(out)).toEqual(['two', 'one']);
    expect((await sizes(out)).map((page) => page.width)).toEqual([500, 100]);
  });

  it('shares resources when a file is given twice', async () => {
    const { doc } = await makeDoc([{}]);
    const noise = Uint8Array.from({ length: 40_000 }, (_, i) => (i * 7919 + (i >> 3)) % 251);
    const stream = doc.context.register(doc.context.stream(noise));
    doc.getPage(0).node.setXObject(PDFName.of('Big'), stream);
    const pdf = toBlob(await doc.save());
    const once = await assemble([pdf], all(0, 1));
    const twice = await assemble([pdf, pdf], [...all(0, 1), ...all(1, 1)]);
    expect((await sizes(twice)).length).toBe(2);
    expect(twice.size).toBeLessThan(once.size * 1.1);
  });

  it('keeps links, and points them at the new pages', async () => {
    const { doc } = await makeDoc([{ text: ['a'] }, { text: ['b'] }, { text: ['c'] }]);
    const [a, b, c] = doc.getPages();
    addLink(a, c);
    addLink(a, b);
    addWebLink(a, 'https://example.com/');
    const out = await assemble(
      [toBlob(await doc.save())],
      [
        { source: 0, page: 2 },
        { source: 0, page: 0 },
      ],
    );
    const result = await load(out);
    const annots = result.getPage(1).node.Annots()!;
    // The link to the page that was left out is gone.
    expect(annots.size()).toBe(2);
    const link = String(result.context.lookup(annots.get(0)));
    expect(link).toContain(`/Dest [ ${result.getPage(0).ref} /Fit ]`);
    expect(String(result.context.lookup(annots.get(1)))).toContain('https://example.com/');
  });

  it('does not bring along pages that a link leads to', async () => {
    const { doc } = await makeDoc([{}, {}]);
    const noise = Uint8Array.from({ length: 50_000 }, (_, i) => (i * 6151 + (i >> 2)) % 253);
    const stream = doc.context.register(doc.context.stream(noise));
    doc.getPage(1).node.setXObject(PDFName.of('Big'), stream);
    addLink(doc.getPage(0), doc.getPage(1));
    const pdf = toBlob(await doc.save());
    const out = await assemble([pdf], [{ source: 0, page: 0 }]);
    expect(out.size).toBeLessThan(5_000);
  });

  it('keeps form fields, apart by name across documents', async () => {
    const make = async (value: string) => {
      const { doc } = await makeDoc([{}, {}]);
      const field = doc.getForm().createTextField('name');
      field.setText(value);
      field.addToPage(doc.getPage(1), { x: 20, y: 20, width: 100, height: 20 });
      return toBlob(await doc.save());
    };
    const pdfs = [await make('first'), await make('second')];
    const out = await assemble(pdfs, [...all(0, 2), ...all(1, 2)]);
    expect((await readForm(out)).map((f) => [f.name, f.value, f.page])).toEqual([
      ['name', 'first', 1],
      ['name_2', 'second', 3],
    ]);
    const without = await assemble(pdfs, [{ source: 0, page: 0 }]);
    expect(await readForm(without)).toEqual([]);
  });

  it('keeps the title', async () => {
    const { doc } = await makeDoc();
    doc.setTitle('Report');
    const out = await assemble([toBlob(await doc.save())], all(0, 1));
    expect((await info(out)).title).toBe('Report');
  });

  it('refuses an empty list and pages that are not there', async () => {
    const pdf = await abc();
    await expect(assemble([pdf], [])).rejects.toMatchObject({ code: 'empty' });
    for (const ref of [
      { source: 1, page: 0 },
      { source: 0, page: 3 },
      { source: 0, page: -1 },
      { source: 0, page: 0.5 },
    ]) {
      await expect(assemble([pdf], [ref])).rejects.toMatchObject({ code: 'invalid' });
    }
  });
});

describe('resizePages', () => {
  const corners = async (pdf: Blob) => {
    const doc = await open(pdf);
    const items = await doc.text(0);
    const [page] = doc.info.pages;
    doc.destroy();
    return { items, page };
  };

  it.each([0, 90, 180, 270] as Rotation[])(
    'scales the visible box onto the page, centred, at %s degrees',
    async (rotate) => {
      const pdf = await makePdf([
        { width: 400, height: 600, crop: [50, 80, 300, 400], rotate, text: ['Marker'] },
      ]);
      const before = await corners(pdf);
      const after = await corners(await resizePages(pdf, 'a4'));
      const { page } = after;
      const sideways = rotate === 90 || rotate === 270;
      expect(page.rotation).toBe(rotate);
      expect(page.width).toBeCloseTo(sideways ? 841.89 : 595.28, 1);
      expect(page.height).toBeCloseTo(sideways ? 595.28 : 841.89, 1);
      const scale = Math.min(page.width / before.page.width, page.height / before.page.height);
      const [was, is] = [before.items[0], after.items[0]];
      expect(is.height).toBeCloseTo(was.height * scale, 1);
      expect(is.angle).toBeCloseTo(was.angle, 1);
      const dx = (page.width - before.page.width * scale) / 2;
      const dy = (page.height - before.page.height * scale) / 2;
      expect(is.x).toBeCloseTo(was.x * scale + dx, 1);
      expect(is.y).toBeCloseTo(was.y * scale + dy, 1);
    },
  );

  it('keeps the orientation of each page, and moves annotations with it', async () => {
    const { doc } = await makeDoc([{}, { width: 400, height: 200 }]);
    addWebLink(doc.getPage(0), 'https://example.com/');
    const out = await resizePages(toBlob(await doc.save()), { width: 600, height: 800 });
    expect((await sizes(out)).map((page) => [page.width, page.height])).toEqual([
      [600, 800],
      [800, 600],
    ]);
    const result = await load(out);
    const annot = result.context.lookup(result.getPage(0).node.Annots()!.get(0));
    // Twice the size; the 300x400 page fills the new one.
    expect(String(annot)).toContain('/Rect [ 20 80 120 120 ]');
  });

  it('leaves the old page content behind', async () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line number ${i} of the page`);
    const pdf = await makePdf(Array.from({ length: 10 }, () => ({ text: lines })));
    const out = await resizePages(pdf, 'a4');
    expect(out.size).toBeLessThan(pdf.size * 1.6);
    const result = await load(out);
    const streams = result.context
      .enumerateIndirectObjects()
      .filter(([, object]) => object.constructor.name === 'PDFRawStream');
    // For each page a form and the stream that draws it, not the content it had too.
    expect(streams.length).toBeLessThanOrEqual(10 * 2 + 4);
  });

  it('refuses a size that is not one', async () => {
    const pdf = await makePdf();
    for (const size of [
      { width: 0, height: 100 },
      { width: 100, height: NaN },
      { width: 20000, height: 100 },
    ]) {
      await expect(resizePages(pdf, size)).rejects.toMatchObject({ code: 'invalid' });
    }
  });
});
