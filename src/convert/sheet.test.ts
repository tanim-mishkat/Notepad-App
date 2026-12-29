// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { emptyWorkbook, addSheet, pasteCells, setCell, write } from '../editors/sheet/engine';
import { convert, formatLabel, targetsFor } from './registry';
import { MAX_PDF_CELLS, sheetDocument } from './sheetToPdf';

// The canvas needs a real browser: every drawn block is one 1x1 line here.
const { draw, drawn } = vi.hoisted(() => {
  const image =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpkIQAAAABJRU5ErkJggg==';
  const drawn: string[] = [];
  const draw = (block: { text: string }) => {
    drawn.push(block.text);
    return [{ image, width: 10, height: 12 }];
  };
  return { draw, drawn };
});
vi.mock('./lineRender', () => ({ createLineDrawer: async () => draw }));
// Node has no workers: files are read and written here, by the code a worker would run.
vi.mock('../editors/sheet/engine', async (importOriginal) => {
  const { readBook, writeBook } = await import('../editors/sheet/engine/io');
  return {
    ...(await importOriginal<typeof import('../editors/sheet/engine')>()),
    read: async (file: Blob, name: string) => readBook(await file.arrayBuffer(), name),
    write: writeBook,
  };
});

const SOURCES = ['xlsx', 'xls', 'ods', 'csv', 'tsv'] as const;
/** Read, but not written. */
const READ_ONLY = ['xlsm', 'xlsb'];
const TARGETS = ['pdf', 'xlsx', 'csv', 'ods', 'xls', 'tsv', 'json', 'html', 'md', 'txt'];

const sample = () =>
  pasteCells(emptyWorkbook(), 0, { row: 0, col: 0 }, [
    ['item', 'price'],
    ['tea | <b>', '2.50'],
    ['two\nlines', '=B2*2'],
  ]);

const file = async (format: (typeof SOURCES)[number], name = 'Stock') =>
  new File([await write(sample(), format)], `${name}.${format}`);

const pages = (pdf: string) => pdf.match(/\/Type \/Page\b/g)?.length ?? 0;
const latin1 = async (blob: Blob) => Buffer.from(await blob.arrayBuffer()).toString('latin1');

describe('spreadsheet conversions', () => {
  it('lists the targets of every spreadsheet in menu order, without itself', () => {
    for (const from of [...SOURCES, ...READ_ONLY]) {
      expect(targetsFor(from)).toEqual(TARGETS.filter((to) => to !== from));
    }
    expect(['ods', 'tsv', 'json', 'xls'].map(formatLabel)).toEqual([
      'OpenDocument',
      'TSV',
      'JSON',
      'Excel 97–2003',
    ]);
  });

  it.each(SOURCES)('converts %s to every target', async (from) => {
    const input = await file(from);
    const types: Record<string, string> = {
      pdf: 'application/pdf',
      csv: 'text/csv',
      tsv: 'text/tab-separated-values',
      json: 'application/json',
      html: 'text/html',
      md: 'text/markdown',
      txt: 'text/plain',
      xls: 'application/vnd.ms-excel',
      ods: 'application/vnd.oasis.opendocument.spreadsheet',
      xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
    for (const to of targetsFor(from)) {
      const out = await convert(input, to);
      expect([out.name, out.type]).toEqual([`Stock.${to}`, types[to]]);
      if (to === 'pdf') expect((await latin1(out)).startsWith('%PDF-')).toBe(true);
      else if (to === 'json') {
        expect(JSON.parse(await out.text())).toHaveLength(2);
      } else if (['xlsx', 'xls', 'ods', 'csv', 'tsv'].includes(to)) {
        // An independent reader takes it.
        const data = new Uint8Array(await out.arrayBuffer());
        const book = XLSX.read(data, { type: 'array', raw: true });
        const sheet = book.Sheets[book.SheetNames[0]!]!;
        expect(XLSX.utils.sheet_to_json(sheet, { header: 1 })).toHaveLength(3);
      } else expect(await out.text()).toContain('tea');
    }
  });

  it('writes a Markdown table that shows each cell as text', async () => {
    const out = await convert(await file('csv'), 'md');
    // The note writer lines the columns up.
    expect((await out.text()).replace(/ +/g, ' ').replace(/-+/g, '---')).toBe(
      '| item | price |\n| --- | --- |\n| tea \\| \\<b> | 2.5 |\n| two<br>lines | 5 |\n',
    );
  });

  it('writes plain text with a line per row', async () => {
    const out = await convert(await file('xlsx'), 'txt');
    expect(await out.text()).toBe('item\tprice\ntea | <b>\t2.5\ntwo lines\t5\n');
  });

  it.each([
    ['many cells', '1\n'.repeat(10_001)],
    ['many columns', `${'1,'.repeat(50)}1\n`],
  ])('refuses a Markdown table of too %s to be a note', async (_, text) => {
    await expect(convert(new File([text], 'long.csv'), 'md')).rejects.toMatchObject({
      name: 'SheetError',
      code: 'too-large',
    });
  });
});

interface Table {
  table: { headerRows: number; widths: number[]; body: Record<string, unknown>[][] };
  pageBreak?: string;
}

const tables = (book: ReturnType<typeof sample>) => {
  const document = sheetDocument(book, 't', () => []);
  const content = document.content as unknown as (Table & Record<string, unknown>)[];
  return { document, content, tables: content.filter((node) => node.table) };
};

const filled = (rows: number, cols: number, header = true) =>
  pasteCells(
    emptyWorkbook(),
    0,
    { row: 0, col: 0 },
    Array.from({ length: rows }, (_, r) =>
      Array.from({ length: cols }, (_, c) => (header && !r ? `head ${c}` : `${r * 100 + c}`)),
    ),
  );

describe('sheet to PDF', () => {
  it('fits a narrow sheet on a portrait page with its name and a repeated header', async () => {
    const { document, content, tables: found } = tables(filled(100, 2));
    expect(document.pageOrientation).toBe('portrait');
    expect(content[0]).toMatchObject({ text: [{ text: 'Sheet1' }] });
    expect(found).toHaveLength(1);
    expect(found[0]!.table.headerRows).toBe(1);
    expect(found[0]!.table.body).toHaveLength(100);
  });

  it('repeats no header where the first row holds numbers', () => {
    expect(tables(filled(3, 2, false)).tables[0]!.table.headerRows).toBe(0);
  });

  it('turns the page for a sheet wider than tall', () => {
    expect(tables(filled(3, 8)).document.pageOrientation).toBe('landscape');
  });

  it('splits a wide sheet left to right, then top to bottom', async () => {
    const { tables: found } = tables(filled(120, 40));
    const starts = found.map(({ table }) => table.body[0]![0]);
    expect(found.length).toBeGreaterThan(4);
    expect(found.every(({ table }) => table.headerRows === 1)).toBe(true);
    // The second table holds further columns of the same rows.
    expect(found[1]!.table.body).toHaveLength(found[0]!.table.body.length);
    expect(found[0]!.table.body[1]![0]).not.toEqual(found[1]!.table.body[1]![0]);
    expect(starts[0]).not.toEqual(starts[1]);
    expect(found.slice(1).every((node) => node.pageBreak === 'before')).toBe(true);
    const widest = Math.max(
      ...found.map(({ table }) => table.widths.reduce((sum, w) => sum + w + 6.5, 0)),
    );
    expect(widest).toBeLessThanOrEqual(841.89 - 72);

    // Each table is one page: the estimate leaves pdfmake no reason to break one.
    const csv = await write(filled(120, 40), 'csv');
    const pdf = await latin1(await convert(new File([csv], 'w.csv'), 'pdf'));
    expect(pages(pdf)).toBe(found.length);
    expect(pdf).toContain('/MediaBox [0 0 841.89 595.28]');
  });

  it('starts each visible sheet on its own page, turned as it needs', async () => {
    let book = addSheet(addSheet(filled(3, 2), 'Wide'), 'Secret');
    book = setCell(book, 1, 0, 15, 'x');
    book = setCell(book, 1, 0, 0, 'y');
    book.sheets[2] = { ...book.sheets[2]!, hidden: true };
    const { document } = tables(book);
    const headings = (document.content as { text?: unknown; pageBreak?: string }[]).filter(
      (node) => node.pageBreak,
    );
    expect(headings).toHaveLength(1);
    expect(headings[0]).toMatchObject({ pageOrientation: 'landscape' });
    const source = new File([await write(book, 'xlsx')], 'b.xlsx');
    expect(pages(await latin1(await convert(source, 'pdf')))).toBe(2);
  });

  it.each([
    ['Arabic', 'مرحبا بالعالم'],
    ['Bengali', 'বাংলা লেখা'],
    ['Chinese', '中文内容'],
  ])('draws %s text, in cells and in the sheet name', async (_, text) => {
    drawn.length = 0;
    let book = setCell(emptyWorkbook(), 0, 0, 0, text);
    book = { sheets: [{ ...book.sheets[0]!, name: text }] };
    const source = new File([await write(book, 'xlsx')], 'x.xlsx');
    const pdf = await latin1(await convert(source, 'pdf'));
    expect(drawn.filter((line) => line === text).length).toBeGreaterThanOrEqual(2);
    expect(pdf).toContain('/Subtype /Image');
  });

  it('has a size limit, said before any work', () => {
    const book = filled(MAX_PDF_CELLS + 1, 1, false);
    expect(() => sheetDocument(book, 't', draw)).toThrowError(
      expect.objectContaining({ code: 'too-large' }),
    );
  });

  it('cuts long runs of empty rows and columns to one', () => {
    let book = setCell(emptyWorkbook(), 0, 0, 0, 'a');
    book = setCell(book, 0, 9000, 500, 'b');
    const [table] = tables(book).tables;
    expect(table!.table.body).toHaveLength(3);
    expect(table!.table.widths).toHaveLength(3);
  });

  it('makes a page for an empty sheet', async () => {
    const pdf = await latin1(await convert(new File([''], 'e.csv'), 'pdf'));
    expect(pages(pdf)).toBe(1);
  });
});
