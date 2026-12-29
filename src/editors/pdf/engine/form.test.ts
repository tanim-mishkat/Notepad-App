// @vitest-environment node
import {
  decodePDFRawStream,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFString,
} from '@cantoo/pdf-lib';
import { beforeAll, describe, expect, it } from 'vitest';
import { applyMarks, assemble, fillForm, open, readForm } from '.';
import { makeDoc, toBlob, useFakeWorker, words } from './fixture';

beforeAll(useFakeWorker);

const at = (y: number) => ({ x: 20, y, width: 160, height: 20 });
const load = async (pdf: Blob) => PDFDocument.load(await pdf.arrayBuffer());
const text = (value: string) => PDFHexString.fromText(value);
const flat = (pdf: Blob, values: Record<string, string | boolean | string[]>) =>
  fillForm(pdf, values, { flatten: true });

async function items(pdf: Blob) {
  const doc = await open(pdf);
  const items = await doc.text(0);
  doc.destroy();
  return items;
}

/** A form with one field, made by `add`. */
async function form(add: (doc: PDFDocument) => void) {
  const { doc } = await makeDoc();
  add(doc);
  return toBlob(await doc.save());
}

const countries = [
  ['us', 'United States'],
  ['de', 'Germany'],
  ['fr', 'France'],
];

/** A drop-down whose stored values are not what it shows. */
const pairs = (stored: string) =>
  form((doc) => {
    const list = doc.getForm().createDropdown('country');
    list.addToPage(doc.getPage(0), at(300));
    list.acroField.setOptions(
      countries.map(([value, label]) => ({ value: text(value), display: text(label) })),
    );
    list.acroField.dict.set(PDFName.of('V'), text(stored));
  });

const stored = async (pdf: Blob, name: string) => {
  const field = (await load(pdf)).getForm().getField(name);
  return String(field.acroField.dict.get(PDFName.of('V')));
};

describe('choices with a stored value and a label', () => {
  it('are read and written by their stored value, and show the label', async () => {
    const pdf = await pairs('de');
    const [field] = await readForm(pdf);
    expect(field.options).toEqual(countries.map(([value, label]) => ({ value, label })));
    expect(field.value).toBe('de');
    const out = await fillForm(pdf, { country: 'fr' });
    expect((await readForm(out))[0].value).toBe('fr');
    expect(await stored(out, 'country')).toBe(String(text('fr')));
    expect(await words(await flat(pdf, { country: 'us' }))).toEqual(['United States']);
    await expect(fillForm(pdf, { country: 'Germany' })).rejects.toMatchObject({ code: 'invalid' });
  });

  it('take back a label that was stored as the value', async () => {
    const pdf = await pairs('Germany');
    const [field] = await readForm(pdf);
    expect(field.value).toBe('de');
    const out = await fillForm(pdf, { country: field.value });
    expect(await stored(out, 'country')).toBe(String(text('de')));
  });

  it('take several values where the field does', async () => {
    const pdf = await form((doc) => {
      const list = doc.getForm().createOptionList('many');
      list.addOptions(['a', 'b', 'c']);
      list.enableMultiselect();
      list.select(['a']);
      list.addToPage(doc.getPage(0), { x: 20, y: 200, width: 100, height: 80 });
    });
    const [field] = await readForm(pdf);
    expect([field.value, field.multiple]).toEqual([['a'], true]);
    const out = await fillForm(pdf, { many: ['c', 'b'] });
    expect((await readForm(out))[0].value).toEqual(['c', 'b']);
    const saved = (await load(out)).getForm().getField('many').acroField.dict;
    expect(String(saved.get(PDFName.of('I')))).toBe('[ 1 2 ]');
    expect((await readForm(await fillForm(out, { many: [] })))[0].value).toEqual([]);
    for (const value of ['a', ['z']]) {
      await expect(fillForm(pdf, { many: value })).rejects.toMatchObject({ code: 'invalid' });
    }
  });
});

describe('fields', () => {
  it('say what the file calls them for a reader, where it does', async () => {
    const pdf = await form((doc) => {
      const named = doc.getForm().createTextField('f1_01[0]');
      named.addToPage(doc.getPage(0), at(300));
      named.acroField.dict.set(PDFName.of('TU'), text('  First name  '));
      doc.getForm().createTextField('plain').addToPage(doc.getPage(0), at(200));
    });
    const fields = await readForm(pdf);
    expect(fields.map(({ name, label }) => [name, label])).toEqual([
      ['f1_01[0]', 'First name'],
      ['plain', undefined],
    ]);
    expect('label' in fields[1]).toBe(false);
  });

  it('take the font size and colour that the form sets for all', async () => {
    const pdf = await form((doc) => {
      const field = doc.getForm().createTextField('t');
      field.addToPage(doc.getPage(0), { x: 20, y: 300, width: 200, height: 40 });
      field.acroField.dict.delete(PDFName.of('DA'));
      field.acroField.getWidgets()[0].dict.delete(PDFName.of('DA'));
      doc.getForm().acroForm.dict.set(PDFName.of('DA'), PDFString.of('/Helv 8 Tf 1 0 0 rg'));
    });
    const out = await fillForm(pdf, { t: 'small' });
    const [widget] = (await load(out)).getForm().getField('t').acroField.getWidgets();
    const appearance = widget.getNormalAppearance();
    const stream = (await load(out)).context.lookup(appearance as never) as PDFRawStream;
    const drawn = new TextDecoder().decode(decodePDFRawStream(stream).decode());
    expect(drawn).toContain('1 0 0 rg');
    const [item] = await items(await flat(pdf, { t: 'small' }));
    expect(item.height).toBeCloseTo(8, 1);
  });

  it('say when they are hidden and how long they can be', async () => {
    const pdf = await form((doc) => {
      const short = doc.getForm().createTextField('short');
      short.setMaxLength(3);
      short.addToPage(doc.getPage(0), at(300));
      const unseen = doc.getForm().createTextField('unseen');
      unseen.addToPage(doc.getPage(0), at(250));
      unseen.acroField.getWidgets()[0].setFlagTo(2, true);
    });
    const [short, unseen] = await readForm(pdf);
    expect([short.maxLength, short.hidden]).toEqual([3, undefined]);
    expect([unseen.maxLength, unseen.hidden]).toEqual([undefined, true]);
    await expect(fillForm(pdf, { short: 'long' })).rejects.toMatchObject({
      code: 'invalid',
      message: '"short" takes at most 3 characters',
    });
  });

  it('do not show a password', async () => {
    const pdf = await form((doc) => {
      const field = doc.getForm().createTextField('secret');
      field.enablePassword();
      field.addToPage(doc.getPage(0), at(300));
    });
    const out = await flat(pdf, { secret: 'hunter2' });
    expect(await words(out)).toEqual(['•'.repeat(7)]);
  });

  it('are one field, shown twice, on a page used twice', async () => {
    const pdf = await form((doc) => {
      doc.getForm().createTextField('name').addToPage(doc.getPage(0), at(300));
    });
    const twice = await assemble(
      [pdf],
      [
        { source: 0, page: 0 },
        { source: 0, page: 0 },
      ],
    );
    const fields = await readForm(twice);
    expect(fields.map((field) => field.name)).toEqual(['name']);
    expect(fields[0].widgets.map((widget) => widget.page)).toEqual([0, 1]);
    expect(await words(await flat(twice, { name: 'Ada' }))).toEqual(['Ada', 'Ada']);
  });

  it('that are XFA alone are left as they are by marks', async () => {
    const pdf = await form((doc) => {
      doc.catalog.getOrCreateAcroForm().dict.set(PDFName.of('XFA'), PDFString.of('<xdp/>'));
    });
    const out = await load(await applyMarks(pdf, [], { flatten: true }));
    expect(out.catalog.getAcroForm()?.dict.has(PDFName.of('XFA'))).toBe(true);
  });

  it('can be made part of the page before marks go over them', async () => {
    const pdf = await form((doc) => {
      const field = doc.getForm().createTextField('name');
      field.setText('Ada');
      field.addToPage(doc.getPage(0), at(300));
    });
    const out = await applyMarks(
      pdf,
      [{ type: 'text', page: 0, x: 30, y: 85, text: 'SIGNED HERE', size: 12, color: '#000000' }],
      { flatten: true },
    );
    const result = await load(out);
    expect(result.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict)).toBeUndefined();
    expect(result.getPage(0).node.Annots()?.size() ?? 0).toBe(0);
    expect(await words(out)).toEqual(['Ada SIGNED HERE']);
  });
});

/** Content that leaves the graphics state other than it found it. */
const unbalanced = (content: string): [string, string][] => {
  const half = '0.5 0 0 0.5 0 0 cm';
  return [
    ['nothing wrong', content],
    ['an open q', `q ${half}\n${content}`],
    ['a transform before an open q', `0.5 0 0 0.5 30 30 cm q\n${content}`],
    ['two open q', `q ${half} q 0.5 0 0 0.5 50 50 cm\n${content}`],
    ['a Q too many at the start', `Q ${half}\n${content}`],
    ['two Q too many at the end', `${content}Q Q ${half}`],
    ['a transform left over', `${half}\n${content}`],
    ['a clip left open', `q 0 0 50 50 re W n\n${content}`],
    ['text left open', `${content}BT /F1 10 Tf 1 0 0 1 200 200 Tm (x) Tj`],
  ];
};

describe.each(unbalanced('BT /F1 12 Tf 100 200 Td (page) Tj ET\n'))(
  'a page with %s',
  (_, content) => {
    const page = () =>
      form((doc) => {
        const [first] = doc.getPages();
        first.node.set(PDFName.Contents, doc.context.register(doc.context.stream(content)));
        const font = doc.context.register(
          doc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }),
        );
        first.node.setFontDictionary(PDFName.of('F1'), font);
        const field = doc.getForm().createTextField('name');
        field.addToPage(first, at(300));
      });
    const found = async (pdf: Blob, word: string) =>
      (await items(pdf)).find((item) => item.text === word)!;

    it('takes a mark where it is asked for', async () => {
      const out = await applyMarks(await page(), [
        { type: 'text', page: 0, x: 70, y: 90, text: 'Here', size: 20, color: '#ff0000' },
      ]);
      const item = await found(out, 'Here');
      expect(item.x).toBeCloseTo(70, 1);
      expect(item.height).toBeCloseTo(20, 1);
      expect(item.y).toBeGreaterThan(88);
      expect(item.y).toBeLessThan(96);
    });

    it('takes a flattened field where the field was', async () => {
      const item = await found(await flat(await page(), { name: 'Value' }), 'Value');
      expect(item.x).toBeGreaterThan(20);
      expect(item.x).toBeLessThan(25);
      // The field runs from 80 to 100 below the top.
      expect(item.y).toBeGreaterThan(78);
      expect(item.y).toBeLessThan(92);
    });
  },
);
