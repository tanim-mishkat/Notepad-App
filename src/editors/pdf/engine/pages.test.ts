// @vitest-environment node
import { PDFDocument, PDFName, PDFString, type PDFPage } from '@cantoo/pdf-lib';
import { beforeAll, describe, expect, it } from 'vitest';
import { assemble, fillForm, info, open, readForm, resizePages } from '.';
import { addLink, addWebLink, makeDoc, makePdf, toBlob, useFakeWorker, words } from './fixture';
import { closeRaw, openRaw } from './pdfjs';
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

/** A link over the page's corner that does `what`. */
function link(page: PDFPage, what: object) {
  const { context } = page.doc;
  const annot = context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 10, 10], ...what });
  page.node.addAnnot(context.register(annot));
}

const pageObjects = async (pdf: Blob) =>
  (await load(pdf)).context
    .enumerateIndirectObjects()
    .filter(([, object]) => String(object).includes('/Type /Page\n')).length;

const linked = async (pdf: Blob, page = 0) => {
  const doc = await open(pdf);
  const links = await doc.links(page);
  doc.destroy();
  return links.map((found) => found.url ?? found.page);
};

describe('assemble, what it must not bring along', () => {
  const next = async (to: number) => {
    const { doc } = await makeDoc([{}, {}, {}]);
    const pages = doc.getPages();
    link(pages[0], {
      A: {
        S: 'URI',
        URI: PDFString.of('https://example.com/'),
        Next: { S: 'GoTo', D: [pages[to].ref, PDFName.of('Fit')] },
      },
    });
    return toBlob(await doc.save());
  };

  it.each([
    ['left out', 2],
    ['kept', 1],
  ])('a second copy of a page that a chained action leads to, %s', async (_, to) => {
    const out = await assemble([await next(to)], all(0, 2));
    expect(await pageObjects(out)).toBe(2);
    expect(await linked(out)).toEqual(['https://example.com/']);
  });

  it('a removed page that a widget action leads to', async () => {
    const { doc } = await makeDoc([{}, { text: ['gone'] }]);
    const [first, second] = doc.getPages();
    const button = doc.getForm().createCheckBox('go');
    button.addToPage(first, { x: 10, y: 10, width: 10, height: 10 });
    const [widget] = button.acroField.getWidgets();
    const chain = { S: 'GoTo', D: [second.ref, PDFName.of('Fit')] };
    widget.dict.set(PDFName.of('PA'), doc.context.obj(chain));
    const out = await assemble([toBlob(await doc.save())], all(0, 1));
    expect(await pageObjects(out)).toBe(1);
  });
});

describe('named destinations', () => {
  it('follow their pages from a tree and from an old dictionary alike', async () => {
    const { doc } = await makeDoc([{}, {}, {}]);
    const [first, second, third] = doc.getPages();
    const to = (page: PDFPage) => doc.context.obj([page.ref, PDFName.of('Fit')]);
    doc.catalog.set(PDFName.of('Dests'), doc.context.obj({ old: to(second) }));
    const names = [PDFString.of('new'), to(third)];
    doc.catalog.set(PDFName.of('Names'), doc.context.obj({ Dests: { Names: names } }));
    link(first, { Dest: PDFString.of('new') });
    link(first, { Dest: PDFName.of('old') });
    const out = await assemble(
      [toBlob(await doc.save())],
      [0, 2, 1].map((page) => ({ source: 0, page })),
    );
    expect(await linked(out)).toEqual([1, 2]);
  });

  it('do not freeze a document with thousands of links', { timeout: 60_000 }, async () => {
    const { doc } = await makeDoc(Array.from({ length: 100 }, () => ({})));
    const pages = doc.getPages();
    const key = (i: number) => `d${String(i).padStart(5, '0')}`;
    // Far more names than links: the scan for each link grew with both.
    const names = Array.from({ length: 20_000 }, (_, i) => [
      PDFString.of(key(i)),
      doc.context.obj([pages[i % 100].ref, PDFName.of('Fit')]),
    ]).flat();
    doc.catalog.set(PDFName.of('Names'), doc.context.obj({ Dests: { Names: names } }));
    for (let i = 0; i < 6000; i++) {
      link(pages[i % 100], { Dest: PDFString.of(key((i * 4999) % 20_000)) });
    }
    const pdf = toBlob(await doc.save());
    const start = performance.now();
    const out = await assemble([pdf], all(0, 100));
    // A second or two here; the scan took half a minute.
    expect(performance.now() - start).toBeLessThan(10_000);
    expect(await linked(out, 1)).toHaveLength(60);
  });
});

describe('layers', () => {
  const layered = async (off: 'list' | 'base') => {
    const { doc } = await makeDoc();
    const layer = doc.context.register(doc.context.obj({ Type: 'OCG', Name: PDFString.of(off) }));
    const view = off === 'list' ? { OFF: [layer] } : { BaseState: 'OFF', ON: [] };
    doc.catalog.set(PDFName.of('OCProperties'), doc.context.obj({ OCGs: [layer], D: view }));
    return toBlob(await doc.save());
  };

  it.each([
    ['list', 'base'],
    ['base', 'list'],
  ] as const)('stay hidden, merging %s with %s', async (one, two) => {
    const out = await assemble(
      [await layered(one), await layered(two)],
      [...all(0, 1), ...all(1, 1)],
    );
    const doc = await openRaw(out);
    const config = await doc.getOptionalContentConfig();
    const shown = [...config].map(([, group]) => (group as { visible: boolean }).visible);
    await closeRaw(doc);
    expect(shown).toEqual([false, false]);
  });
});

describe('resizePages, what points at a place', () => {
  // A 300x400 page onto 600x800: twice the size, nothing shifted.
  const size = { width: 600, height: 800 };

  it('moves the destinations of links, bookmarks and names', async () => {
    const { doc } = await makeDoc([{}, {}]);
    const [first, second] = doc.getPages();
    const to = (...how: (string | number | null)[]) =>
      doc.context.obj([
        second.ref,
        ...how.map((part) => (typeof part === 'string' ? PDFName.of(part) : part)),
      ]);
    link(first, { Dest: to('XYZ', 10, 380, null) });
    link(first, { A: { S: 'GoTo', D: to('FitH', 100) } });
    const names = [PDFString.of('n'), to('FitR', 1, 2, 3, 4)];
    doc.catalog.set(PDFName.of('Names'), doc.context.obj({ Dests: { Names: names } }));
    const root = doc.context.nextRef();
    const bookmark = doc.context.register(
      doc.context.obj({ Title: PDFString.of('b'), Parent: root, Dest: to('FitV', 50) }),
    );
    doc.context.assign(root, doc.context.obj({ First: bookmark, Last: bookmark, Count: 1 }));
    doc.catalog.set(PDFName.of('Outlines'), root);
    const result = await load(await resizePages(toBlob(await doc.save()), size));
    const found = result.context
      .enumerateIndirectObjects()
      .map(([, object]) => String(object))
      .join('\n');
    for (const moved of ['/XYZ 20 760 null', '/FitH 200', '/FitR 2 4 6 8', '/FitV 100']) {
      expect(found).toContain(moved);
    }
  });

  it('scales fixed field font sizes', async () => {
    const { doc } = await makeDoc();
    const field = doc.getForm().createTextField('t');
    field.addToPage(doc.getPage(0), { x: 20, y: 20, width: 100, height: 20 });
    field.setFontSize(9);
    const out = await resizePages(toBlob(await doc.save()), size);
    const redrawn = await fillForm(out, { t: 'sized' }, { flatten: true });
    const shown = await open(redrawn);
    const [item] = await shown.text(0);
    shown.destroy();
    expect(item.height).toBeCloseTo(18, 1);
  });
});
