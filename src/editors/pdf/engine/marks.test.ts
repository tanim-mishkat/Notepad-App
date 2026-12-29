// @vitest-environment node
import { PDFDocument, PDFName } from '@cantoo/pdf-lib';
import { beforeAll, describe, expect, it } from 'vitest';
import { applyMarks, fillForm, info, open, readForm, type Mark } from '.';
import { makeDoc, makePdf, png, toBlob, useFakeWorker, words } from './fixture';
import type { Rotation } from './types';

beforeAll(useFakeWorker);

const rotations: Rotation[] = [0, 90, 180, 270];
const offset = (rotate: Rotation) => ({
  width: 400,
  height: 600,
  crop: [50, 80, 300, 400] as [number, number, number, number],
  rotate,
});

const textMark = (x: number, y: number, text = 'Here', page = 0): Mark => ({
  type: 'text',
  page,
  x,
  y,
  text,
  size: 20,
  color: '#ff0000',
});

describe('applyMarks', () => {
  it.each(rotations)('puts text where asked at %s degrees', async (rotate) => {
    const pdf = await makePdf([offset(rotate)]);
    const out = await applyMarks(pdf, [textMark(70, 90)]);
    const doc = await open(out);
    const [item] = await doc.text(0);
    doc.destroy();
    expect(item.text).toBe('Here');
    expect(item.angle).toBeCloseTo(0, 1);
    expect(item.height).toBeCloseTo(20, 1);
    expect(item.x).toBeCloseTo(70, 1);
    // The baseline is 0.93 of the size under the top; pdf.js puts the top 0.8 or so above it.
    expect(item.y).toBeGreaterThan(88);
    expect(item.y).toBeLessThan(96);
  });

  it('writes each line, and wraps at the edge of the page', async () => {
    const pdf = await makePdf();
    const out = await applyMarks(pdf, [textMark(200, 50, 'one two three four\nfive')]);
    const doc = await open(out);
    const items = await doc.text(0);
    doc.destroy();
    expect(items.map((item) => item.text)).toEqual(['one two', 'three four', 'five']);
    expect(items[1].y - items[0].y).toBeCloseTo(20 * 1.406, 1);
  });

  it('draws the other marks into the page, not as annotations', async () => {
    const pdf = await makePdf([{}, { text: ['kept'] }]);
    const image = await png(40, 20);
    const marks: Mark[] = [
      {
        type: 'ink',
        page: 0,
        points: [
          [[10, 10]],
          [
            [20, 20],
            [40, 40],
          ],
        ],
        width: 3,
        color: '#000000',
        opacity: 0.5,
      },
      {
        type: 'highlight',
        page: 1,
        rects: [{ x: 1, y: 2, width: 30, height: 10 }],
        color: '#ffff00',
      },
      ...(['rect', 'ellipse', 'line', 'arrow'] as const).map((shape): Mark => ({
        type: 'shape',
        page: 0,
        shape,
        x: 100,
        y: 100,
        width: -30,
        height: 40,
        stroke: '#0000ff',
        strokeWidth: 2,
        fill: '#00ff00',
      })),
      { type: 'image', page: 0, x: 5, y: 5, width: 40, height: 20, image },
      { type: 'image', page: 1, x: 5, y: 5, width: 40, height: 20, image },
    ];
    const out = await applyMarks(pdf, marks);
    const result = await PDFDocument.load(await out.arrayBuffer());
    expect(result.getPage(0).node.Annots()?.size() ?? 0).toBe(0);
    const embedded = result.context
      .enumerateIndirectObjects()
      .filter(([, object]) => String(object).includes('/Subtype /Image'));
    // The picture and its transparency, once for both pages.
    expect(embedded).toHaveLength(2);
    expect(await words(out)).toEqual(['', 'kept']);
  });

  it('marks one of two copies of a page only', async () => {
    const { assemble } = await import('.');
    const pdf = await assemble(
      [await makePdf()],
      [
        { source: 0, page: 0 },
        { source: 0, page: 0 },
      ],
    );
    const out = await applyMarks(pdf, [textMark(10, 10, 'first', 0)]);
    expect(await words(out)).toEqual(['first', '']);
  });

  it('refuses a mark it cannot draw, before changing anything', async () => {
    const pdf = await makePdf();
    for (const mark of [
      textMark(0, 0, 'x', 1),
      textMark(NaN, 0),
      { ...textMark(0, 0), color: 'red' } as Mark,
    ]) {
      await expect(applyMarks(pdf, [mark])).rejects.toMatchObject({ code: 'invalid' });
    }
  });
});

async function makeForm(rotate: Rotation = 0) {
  const { doc } = await makeDoc([offset(rotate)]);
  const page = doc.getPage(0);
  const form = doc.getForm();
  const at = (y: number) => ({ x: 70, y, width: 120, height: 20 });
  const name = form.createTextField('name');
  name.addToPage(page, at(400));
  const notes = form.createTextField('notes');
  notes.enableMultiline();
  notes.addToPage(page, { x: 70, y: 300, width: 120, height: 60 });
  const agree = form.createCheckBox('agree');
  agree.addToPage(page, { x: 70, y: 260, width: 15, height: 15 });
  const colour = form.createRadioGroup('colour');
  colour.addOptionToPage('red', page, { x: 70, y: 230, width: 15, height: 15 });
  colour.addOptionToPage('blue', page, { x: 100, y: 230, width: 15, height: 15 });
  const city = form.createDropdown('city');
  city.addOptions(['Dhaka', 'Oslo']);
  city.addToPage(page, at(190));
  const locked = form.createTextField('locked');
  locked.setText('fixed');
  locked.enableReadOnly();
  locked.addToPage(page, at(150));
  return toBlob(await doc.save());
}

const values = {
  name: 'Ada Lovelace',
  notes: 'line one\nline two',
  agree: true,
  colour: 'blue',
  city: 'Oslo',
};

describe('forms', () => {
  it('reads every kind of field', async () => {
    const fields = await readForm(await makeForm());
    expect(fields.map((f) => [f.name, f.kind, f.value, f.readOnly])).toEqual([
      ['name', 'text', '', false],
      ['notes', 'text', '', false],
      ['agree', 'checkbox', false, false],
      ['colour', 'radio', '', false],
      ['city', 'choice', '', false],
      ['locked', 'text', 'fixed', true],
    ]);
    expect(fields[1].multiline).toBe(true);
    expect(fields[3].widgets.map((w) => w.option)).toEqual(['red', 'blue']);
    expect(fields[4].options).toEqual(['Dhaka', 'Oslo'].map((value) => ({ value, label: value })));
    expect((await info(await makeForm())).hasForm).toBe(true);
    expect((await info(await makePdf())).hasForm).toBe(false);
    expect(await readForm(await makePdf())).toEqual([]);
  });

  it.each(rotations)('gives rectangles as displayed at %s degrees', async (rotate) => {
    const [field] = await readForm(await makeForm(rotate));
    // The widget is at 70,400 in user space, its box at 50,80 and 300x400. The border adds a
    // half point all round.
    const want = {
      0: [20, 60],
      90: [320, 20],
      180: [160, 320],
      270: [60, 160],
    }[rotate];
    expect(field.rect.x).toBeCloseTo(want[0] - 0.5, 0);
    expect(field.rect.y).toBeCloseTo(want[1] - 0.5, 0);
    expect(Math.max(field.rect.width, field.rect.height)).toBeCloseTo(121, 0);
    expect(field.rect.width > field.rect.height).toBe(rotate % 180 === 0);
  });

  it('fills fields and reads the values back', async () => {
    const out = await fillForm(await makeForm(), values);
    const read = await readForm(out);
    expect(Object.fromEntries(read.map((f) => [f.name, f.value]))).toEqual({
      ...values,
      locked: 'fixed',
    });
  });

  it('flattens the values into the page', async () => {
    const out = await fillForm(await makeForm(), values, { flatten: true });
    expect(await readForm(out)).toEqual([]);
    const [text] = await words(out);
    for (const word of ['Ada Lovelace', 'line one', 'line two', 'Oslo', 'fixed']) {
      expect(text).toContain(word);
    }
    const result = await PDFDocument.load(await out.arrayBuffer());
    expect(result.catalog.get(PDFName.of('AcroForm'))).toBeUndefined();
    expect(result.getPage(0).node.Annots()?.size() ?? 0).toBe(0);
  });

  it('places flattened text inside its field on a turned page', async () => {
    for (const rotate of rotations) {
      const pdf = await makeForm(rotate);
      const [field] = await readForm(pdf);
      const out = await fillForm(pdf, { name: 'Ada' }, { flatten: true });
      const doc = await open(out);
      const item = (await doc.text(0)).find((i) => i.text === 'Ada')!;
      doc.destroy();
      const { x, y, width, height } = field.rect;
      // The text's own corner, which turns with the page.
      expect(item.x).toBeGreaterThanOrEqual(x - 1);
      expect(item.x).toBeLessThanOrEqual(x + width + 1);
      expect(item.y).toBeGreaterThanOrEqual(y - 1);
      expect(item.y).toBeLessThanOrEqual(y + height + 1);
    }
  });

  it('says that an XFA form is not supported, and drops XFA beside plain fields', async () => {
    const xfaOnly = (await makeDoc()).doc;
    const acro = xfaOnly.catalog.getOrCreateAcroForm();
    acro.dict.set(PDFName.of('XFA'), xfaOnly.context.obj([]));
    const pure = toBlob(await xfaOnly.save({ updateFieldAppearances: false }));
    await expect(readForm(pure)).rejects.toMatchObject({ code: 'xfa' });

    const hybrid = await PDFDocument.load(await (await makeForm()).arrayBuffer());
    hybrid.catalog.getOrCreateAcroForm().dict.set(PDFName.of('XFA'), hybrid.context.obj([]));
    const bytes = await hybrid.save({ updateFieldAppearances: false });
    const out = await fillForm(toBlob(bytes), { name: 'Ada' });
    const result = await PDFDocument.load(await out.arrayBuffer());
    expect(result.catalog.getOrCreateAcroForm().dict.has(PDFName.of('XFA'))).toBe(false);
    expect((await readForm(out))[0].value).toBe('Ada');
  });

  it('refuses values that do not fit the field', async () => {
    const pdf = await makeForm();
    for (const bad of [
      { nobody: 'x' },
      { locked: 'x' },
      { name: true },
      { agree: 'yes' },
      { colour: 'green' },
      { city: 'Paris' },
    ] as Record<string, string | boolean>[]) {
      await expect(fillForm(pdf, bad)).rejects.toMatchObject({ code: 'invalid' });
    }
    await expect(fillForm(await makePdf(), { a: 'b' })).rejects.toMatchObject({ code: 'invalid' });
  });
});
