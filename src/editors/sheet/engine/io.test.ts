// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import {
  addSheet,
  emptyWorkbook,
  extent,
  getCell,
  pasteCells,
  read,
  setCell,
  write as writeInWorker,
  type Workbook,
  type WriteFormat,
} from '.';
import { odsOf, xlsxOf, zipOf } from './fixtures';
import { readBook, writeBook as write } from './io';
import { unzip } from './zip';

const load = async (content: Uint8Array<ArrayBuffer> | Blob, name: string) =>
  readBook(await new Blob([content]).arrayBuffer(), name);

const roundTrip = async (book: Workbook, format: WriteFormat) =>
  load(await write(book, format), `a.${format}`);

const cellAt = (book: Workbook, row: number, col: number, sheet = 0) =>
  getCell(book.sheets[sheet]!, row, col);

const code = (code: string) => expect.objectContaining({ name: 'SheetError', code });

/** Everything about a workbook that we model. */
const model = (book: Workbook) => ({
  date1904: !!book.date1904,
  sheets: book.sheets.map((sheet) => ({
    name: sheet.name,
    hidden: !!sheet.hidden,
    merges: sheet.merges ?? [],
    widths: sheet.colWidths ?? {},
    frozen: [sheet.frozenRows ?? 0, sheet.frozenCols ?? 0],
    cells: Array.from({ length: extent(sheet).rows }, (_, r) =>
      Array.from({ length: extent(sheet).cols }, (_, c) => {
        const cell = getCell(sheet, r, c);
        return cell ? { ...cell } : null;
      }),
    ),
  })),
});

function sample(): Workbook {
  let book = pasteCells(emptyWorkbook(), 0, { row: 0, col: 0 }, [
    ['text', '12.5', '50%', 'TRUE', '2026-12-29'],
    ['=B1*2', '=A1&"<>""\'"', '=1/0', '=SUM(B1:B1)', "'0012"],
    ['1,234.50', '2026-12-29 18:30', '$5', '1e9', '  spaced  '],
    ['=CONCAT(A1,"x")', '=\'Q1 & "more"\'!A1+1', 'line\nbreak', '=A99', 'émoji 😀 中文'],
  ]);
  book = addSheet(book, 'Q1 & "more"');
  book = addSheet(book, "Bob's ünï");
  book = setCell(book, 1, 0, 0, '41');
  book = setCell(book, 2, 9, 9, '=Sheet1!B1');
  const [first, second, third] = book.sheets;
  return {
    sheets: [
      {
        ...first!,
        merges: [{ r0: 5, c0: 0, r1: 6, c1: 2 }],
        colWidths: { 0: 140, 2: 35 },
        frozenRows: 1,
        frozenCols: 2,
      },
      { ...second!, hidden: true },
      { ...third!, frozenRows: 3 },
    ],
  };
}

describe('round trips', () => {
  it.each<WriteFormat>(['xlsx', 'ods'])('keeps everything we model through %s', async (format) => {
    const book = sample();
    const back = await roundTrip(book, format);
    expect(model(back)).toEqual(model(book));
    const again = await roundTrip({ ...back, date1904: true }, format);
    expect(again.date1904).toBe(true);
  });

  it('keeps values, formats and layout through xls, without formulas or panes', async () => {
    const book = sample();
    const back = await roundTrip(book, 'xls');
    const expected = model(book);
    for (const sheet of expected.sheets) {
      sheet.frozen = [0, 0];
      for (const cell of sheet.cells.flat()) if (cell) delete cell.formula;
    }
    expect(model(back)).toEqual(expected);
  });

  it('is read by another reader with the same formulas and cached values', async () => {
    const buffer = await (await write(sample(), 'xlsx')).arrayBuffer();
    const other = XLSX.read(buffer, { cellFormula: true, cellNF: true, xlfn: true });
    expect(other.SheetNames).toEqual(['Sheet1', 'Q1 & "more"', "Bob's ünï"]);
    const sheet = other.Sheets.Sheet1!;
    expect(sheet.A2).toMatchObject({ f: 'B1*2', v: 25 });
    expect(sheet.C2).toMatchObject({ t: 'e', v: 7 });
    expect(sheet.A4).toMatchObject({ f: '_xlfn.CONCAT(A1,"x")', v: 'textx' });
    expect(sheet.E1).toMatchObject({ v: 46385, z: 'yyyy-mm-dd' });
  });

  it('gives back delimited text, one sheet at a time', async () => {
    const book = sample();
    for (const format of ['csv', 'tsv'] as const) {
      const back = await roundTrip(book, format);
      expect(cellAt(back, 1, 4)!.value).toBe('0012');
      expect(cellAt(back, 1, 0)!.value).toBe(25);
      const second = await load(await write(book, format, { sheet: 1 }), `a.${format}`);
      expect(cellAt(second, 0, 0)!.value).toBe(41);
    }
    await expect(write(book, 'csv', { sheet: 9 })).rejects.toEqual(code('invalid'));
  });

  it('makes names fit for a file, and formulas follow', async () => {
    const base = setCell(addSheet(emptyWorkbook()), 1, 0, 0, '1');
    const bad = 'a/b*? far too long a name to keep as it is';
    const book = setCell(
      { sheets: [base.sheets[0]!, { ...base.sheets[1]!, name: bad }] },
      0,
      0,
      0,
      `='${bad}'!A1`,
    );
    for (const format of ['xlsx', 'ods', 'xls'] as const) {
      const back = await roundTrip(book, format);
      expect(back.sheets[1]!.name).toBe('a_b__ far too long a name to ke');
      expect(cellAt(back, 0, 0)!.value).toBe(1);
    }
  });

  it('writes a formula with a syntax error as its text, sparing the file', async () => {
    const book = setCell(emptyWorkbook(), 0, 0, 0, '=1+');
    for (const format of ['xlsx', 'ods'] as const) {
      expect(cellAt(await roundTrip(book, format), 0, 0)).toEqual({ value: '=1+' });
    }
  });

  it('keeps the sheets of an empty workbook', async () => {
    for (const format of ['xlsx', 'ods', 'xls'] as const) {
      const back = await roundTrip(addSheet(emptyWorkbook(), '__proto__'), format);
      expect(back.sheets.map((sheet) => sheet.name)).toEqual(['Sheet1', '__proto__']);
    }
  });
});

const row = (r: number, cells: string) => `<row r="${r}">${cells}</row>`;
const data = (rows: string) => `<sheetData>${rows}</sheetData>`;

describe('files from elsewhere', () => {
  it('reads inline strings, rich text, shared strings and booleans', async () => {
    const book = await load(
      await xlsxOf({
        sheets: [
          data(
            row(
              1,
              '<c r="A1" t="inlineStr"><is><t>inline</t></is></c>' +
                '<c r="B1" t="s"><v>0</v></c><c r="C1" t="b"><v>1</v></c>' +
                '<c r="D1" t="str"><v>str</v></c><c r="E1" t="e"><v>#N/A</v></c>',
            ),
          ),
        ],
        shared: '<si><r><t>ri</t></r><r><rPr><b/></rPr><t>ch</t></r></si>',
      }),
      'a.xlsx',
    );
    expect([0, 1, 2, 3].map((c) => cellAt(book, 0, c)!.value)).toEqual([
      'inline',
      'rich',
      true,
      'str',
    ]);
    expect(cellAt(book, 0, 4)!.error).toBe('#N/A');
  });

  it('expands shared formulas without touching texts and sheet names', async () => {
    const formula = `'Q1 2024'!A1&amp;"A1"&amp;SUM($A1:A$1)&amp;SUM(B:B)`;
    const book = await load(
      await xlsxOf({
        names: ['Main', 'Q1 2024'],
        sheets: [
          data(
            row(1, `<c r="C1"><f t="shared" si="0" ref="C1:D2">${formula}</f><v>0</v></c>`) +
              row(2, '<c r="D2"><f t="shared" si="0"/><v>0</v></c>'),
          ),
          data(row(1, '<c r="A1"><v>1</v></c>')),
        ],
      }),
      'a.xlsx',
    );
    expect(cellAt(book, 1, 3)!.formula).toBe(`'Q1 2024'!B2&"A1"&SUM($A2:B$1)&SUM(C:C)`);
  });

  it('keeps what it cannot calculate: the formula and the file’s result', async () => {
    const cell = (ref: string, formula: string, value: string, type = '') =>
      `<c r="${ref}"${type}><f>${formula}</f><v>${value}</v></c>`;
    const source = await xlsxOf({
      sheets: [
        data(
          row(
            1,
            '<c r="A1"><v>2</v></c>' +
              cell('B1', 'CUBEVALUE(A1)', '42') +
              cell('C1', 'B1*A1', '84') +
              cell('D1', 'Rate*A1', '7') +
              cell('E1', '[Book2.xlsx]Sheet1!A1', '8') +
              cell('F1', 'WEBSERVICE("http://example.com")', 'cached', ' t="str"') +
              cell('G1', 'SUM(Table1[Amount])', '9') +
              cell('H1', 'SUMPRODUCT((A1:A2>1)*A1:A2)', '2'),
          ),
        ),
      ],
      workbook: '<definedNames><definedName name="Rate">Sheet1!$A$1</definedName></definedNames>',
    });
    let book = await load(source, 'a.xlsx');
    const check = (book: Workbook, saved = false) => {
      expect(cellAt(book, 0, 1)).toEqual({
        value: 42,
        formula: 'CUBEVALUE(A1)',
        unsupported: true,
      });
      // A name, another file and a table are not carried over: saved files hold the results.
      const formula = saved ? undefined : expect.any(String);
      for (const [col, value] of [
        [3, 7],
        [4, 8],
        [6, 9],
      ] as const) {
        expect(cellAt(book, 0, col)!.value).toBe(value);
        expect(cellAt(book, 0, col)!.formula).toEqual(formula);
      }
      expect(cellAt(book, 0, 5)).toMatchObject({ value: 'cached', unsupported: true });
      expect(cellAt(book, 0, 7)).toMatchObject({ value: 2, unsupported: true });
      expect(cellAt(book, 0, 1)!.error).toBeUndefined();
    };
    check(book);
    // A formula we can calculate reads the kept result, and follows edits.
    expect(cellAt(book, 0, 2)!.value).toBe(84);
    book = setCell(book, 0, 0, 0, '3');
    check(book);
    expect(cellAt(book, 0, 2)!.value).toBe(126);
    for (const format of ['xlsx', 'ods'] as const) check(await roundTrip(book, format), true);
  });

  it('saves a link to a lost workbook as its last value, which Excel can open', async () => {
    const cell = (ref: string, formula: string) => `<c r="${ref}"><f>${formula}</f><v>8</v></c>`;
    const book = await load(
      await xlsxOf({
        sheets: [data(row(1, cell('A1', '[1]Sheet1!A1') + cell('B1', "SUM('[2]My Sheet'!A1:B2)")))],
      }),
      'a.xlsx',
    );
    expect(cellAt(book, 0, 0)).toMatchObject({ value: 8, unsupported: true });
    const saved = await roundTrip(book, 'xlsx');
    expect(cellAt(saved, 0, 0)).toEqual({ value: 8 });
    expect(cellAt(saved, 0, 1)).toEqual({ value: 8 });
  });

  it('keeps legacy array formulas', async () => {
    const book = await load(
      await xlsxOf({
        sheets: [
          data(
            row(1, '<c r="A1"><f t="array" ref="A1:A2">B1:B2*2</f><v>2</v></c>') +
              row(2, '<c r="A2"><v>4</v></c>'),
          ),
        ],
      }),
      'a.xlsx',
    );
    expect(cellAt(book, 0, 0)).toMatchObject({ value: 2, unsupported: true, array: 'A1:A2' });
    expect(cellAt(await roundTrip(book, 'xlsx'), 0, 0)).toMatchObject({ array: 'A1:A2' });
  });

  it('reads frozen panes, widths, merges and hidden sheets', async () => {
    const sheet =
      '<sheetViews><sheetView workbookViewId="0"><pane xSplit="1" ySplit="2" state="frozen"/></sheetView></sheetViews>' +
      '<cols><col min="2" max="3" width="20" customWidth="1"/></cols>' +
      data(row(1, '<c r="A1"><v>1</v></c>')) +
      '<mergeCells count="1"><mergeCell ref="A3:B4"/></mergeCells>';
    const book = await load(await xlsxOf({ sheets: [sheet] }), 'a.xlsx');
    expect(book.sheets[0]).toMatchObject({
      frozenRows: 2,
      frozenCols: 1,
      merges: [{ r0: 2, c0: 0, r1: 3, c1: 1 }],
    });
    expect(Object.keys(book.sheets[0]!.colWidths!)).toEqual(['1', '2']);
  });

  it('reads what SheetJS writes in its own ways', async () => {
    const ws = XLSX.utils.aoa_to_sheet([['a', 1, new Date(2026, 11, 29)]], { cellDates: true });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'S');
    for (const bookType of ['xlsx', 'xlsb', 'biff8', 'biff5', 'biff2', 'ods', 'fods'] as const) {
      const bytes = new Uint8Array(XLSX.write(wb, { bookType, type: 'array' }) as ArrayBuffer);
      const name = `a.${bookType.startsWith('biff') ? 'xls' : bookType === 'fods' ? 'xml' : bookType}`;
      if (bookType === 'fods') {
        await expect(load(bytes, name)).resolves.toBeDefined();
        continue;
      }
      const book = await load(bytes, name);
      expect(cellAt(book, 0, 0)!.value, bookType).toBe('a');
      expect(cellAt(book, 0, 1)!.value, bookType).toBe(1);
      expect(cellAt(book, 0, 2)!.value, bookType).toBeCloseTo(46385, 0);
    }
  });

  it('takes column widths as characters of the default font', async () => {
    const sheet = `<cols><col min="1" max="1" width="25.7109375" customWidth="1"/></cols>${data('')}`;
    const book = await load(await xlsxOf({ sheets: [sheet] }), 'a.xlsx');
    expect(book.sheets[0]!.colWidths).toEqual({ 0: 180 });
    const written = await write(book, 'xlsx');
    const other = XLSX.read(await written.arrayBuffer(), { cellStyles: true });
    expect(other.Sheets.Sheet1!['!cols']![0]!.width).toBeCloseTo(25.71, 1);
  });

  it('declares the fonts whose digits those widths count', async () => {
    const book = setCell(emptyWorkbook(), 0, 0, 0, 'a');
    const xlsx = new Uint8Array(await (await write(book, 'xlsx')).arrayBuffer());
    const styles = new TextDecoder().decode((await unzip(xlsx)).get('xl/styles.xml'));
    expect(styles).toContain('<sz val="11"/>');
    const xls = XLSX.CFB.read(new Uint8Array(await (await write(book, 'xls')).arrayBuffer()), {
      type: 'array',
    });
    const stream = Uint8Array.from(XLSX.CFB.find(xls, '/Workbook')!.content);
    const at = stream.findIndex((byte, i) => byte === 0x31 && stream[i + 2] === 0x1a);
    // Height in twentieths of a point: 10 pt.
    expect(stream[at + 4]).toBe(200);
  });

  it('reads the defined names of an .ods as names', async () => {
    const book = await load(
      await odsOf(
        '<table:table table:name="T"><table:table-row>' +
          '<table:table-cell table:formula="of:=$$Rate*10&amp;&quot;$$&quot;" office:value-type="float" office:value="20"/>' +
          '</table:table-row></table:table>',
      ),
      'a.ods',
    );
    expect(cellAt(book, 0, 0)).toEqual({ value: 20, formula: 'Rate*10&"$$"', unsupported: true });
  });

  it('reads a web page saved as .xls', async () => {
    const html = new TextEncoder().encode('<table><tr><td>a</td><td>1</td></tr></table>');
    expect(cellAt(await load(html, 'export.xls'), 0, 1)!.value).toBe(1);
  });

  it('goes by content where the name is wrong', async () => {
    const xlsx = await write(setCell(emptyWorkbook(), 0, 0, 0, '5'), 'xlsx');
    expect(cellAt(await load(xlsx, 'data.csv'), 0, 0)!.value).toBe(5);
    const csv = new TextEncoder().encode('a,b');
    expect(cellAt(await load(csv, 'data.dat'), 0, 1)!.value).toBe('b');
  });

  it('reads an .ods made by others', async () => {
    const date =
      '<table:table-cell office:value-type="date" office:date-value="2026-12-29"><text:p>29.12.26</text:p></table:table-cell>';
    const book = await load(
      await odsOf(
        '<table:table table:name="T">' +
          '<table:table-column table:number-columns-repeated="16384"/>' +
          '<table:table-row table:number-rows-repeated="2">' +
          `<table:table-cell table:number-columns-repeated="3" office:value-type="float" office:value="7"/>${date}` +
          '</table:table-row>' +
          '<table:table-row>' +
          '<table:table-cell office:value-type="string"><office:annotation><text:p>note</text:p></office:annotation><text:p>two<text:s text:c="2"/>spaces<text:tab/></text:p><text:p>lines</text:p></table:table-cell>' +
          '<table:table-cell table:formula="of:=SUM([.A1:.C1];1)" office:value-type="float" office:value="22"/>' +
          '<table:table-cell table:formula="of:=ORG.OTHER([$\'T\'.A1])" office:value-type="float" office:value="5"/>' +
          '</table:table-row>' +
          '<table:table-row table:number-rows-repeated="1048000"><table:table-cell table:number-columns-repeated="16384"/></table:table-row>' +
          '</table:table>',
      ),
      'a.ods',
    );
    expect([0, 1, 2].map((c) => cellAt(book, 1, c)!.value)).toEqual([7, 7, 7]);
    expect(cellAt(book, 0, 3)).toEqual({ value: 46385, format: 'yyyy-mm-dd' });
    expect(cellAt(book, 2, 0)!.value).toBe('two  spaces\t\nlines');
    expect(cellAt(book, 2, 1)).toEqual({ value: 22, formula: 'SUM(A1:C1,1)' });
    expect(cellAt(book, 2, 2)).toMatchObject({ value: 5, unsupported: true });
    expect(book.sheets[0]!.rows).toBe(3);
  });
});

describe('files that are refused', () => {
  const bytes = (...values: number[]) => new Uint8Array(values);

  it('refuses empty, cut off and foreign files', async () => {
    const xlsx = new Uint8Array(await (await write(sample(), 'xlsx')).arrayBuffer());
    await expect(load(bytes(), 'a.xlsx')).rejects.toEqual(code('unreadable'));
    await expect(load(xlsx.slice(0, 2000), 'a.xlsx')).rejects.toEqual(code('unreadable'));
    await expect(load(xlsx.slice(0, -10), 'a.xlsx')).rejects.toEqual(code('unreadable'));
    await expect(load(new TextEncoder().encode('a,b'), 'a.xlsx')).rejects.toEqual(
      code('unreadable'),
    );
    await expect(load(await zipOf({ 'hello.txt': 'x' }), 'a.zip')).rejects.toEqual(
      code('unsupported'),
    );
    const png = bytes(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 1, 2, 3, 4, 5, 6, 7);
    await expect(load(png, 'a.csv')).rejects.toEqual(code('unsupported'));
  });

  it('says when a file needs a password', async () => {
    const container = XLSX.CFB.utils.cfb_new();
    XLSX.CFB.utils.cfb_add(container, '/EncryptionInfo', new Uint8Array(64));
    XLSX.CFB.utils.cfb_add(container, '/EncryptedPackage', new Uint8Array(64));
    const xlsx = new Uint8Array(XLSX.CFB.write(container, { type: 'array' }) as number[]);
    await expect(load(xlsx, 'a.xlsx')).rejects.toEqual(code('password-protected'));

    // A BIFF8 workbook whose first record after the start says it is encrypted.
    const record = (type: number, data: number[]) => [
      type & 255,
      type >> 8,
      data.length,
      0,
      ...data,
    ];
    const stream = [
      ...record(0x0809, [0, 6, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      ...record(0x002f, [1, 0, 1, 0, 1, 0, ...Array<number>(48).fill(7)]),
      ...record(0x000a, []),
    ];
    const old = XLSX.CFB.utils.cfb_new();
    XLSX.CFB.utils.cfb_add(old, '/Workbook', new Uint8Array(stream));
    const xls = new Uint8Array(XLSX.CFB.write(old, { type: 'array' }) as number[]);
    await expect(load(xls, 'a.xls')).rejects.toEqual(code('password-protected'));
  });

  it('holds only what a sheet really has, whatever it declares', async () => {
    const sheet =
      '<dimension ref="A1:XFD1048576"/>' +
      data(row(1048576, '<c r="XFD1048576"><v>1</v></c>')) +
      '<mergeCells count="1"><mergeCell ref="A1:XFD1048576"/></mergeCells>' +
      '<hyperlinks><hyperlink ref="A1:XFD1048576" location="x"/></hyperlinks>';
    const book = await load(await xlsxOf({ sheets: [sheet] }), 'a.xlsx');
    expect(cellAt(book, 1048575, 16383)!.value).toBe(1);
    await expect(write(book, 'xlsx')).rejects.toEqual(code('too-large'));
    await expect(write(book, 'html')).rejects.toEqual(code('too-large'));
    await expect(write(book, 'json')).rejects.toEqual(code('too-large'));
    await expect(write(book, 'xls')).rejects.toEqual(code('too-large'));
    await expect(write(book, 'ods')).rejects.toEqual(code('too-large'));
    // Text and OpenDocument hold the hole in a few bytes.
    const unmerged = { sheets: [{ ...book.sheets[0]!, merges: [] }] };
    expect((await write(unmerged, 'ods')).size).toBeLessThan(10_000);
    expect((await write(book, 'csv')).size).toBeLessThan(10_000_000);
  });

  it('refuses a column range past the sheet', async () => {
    const sheet = `<cols><col min="1" max="2000000000" width="9"/></cols>${data('')}`;
    await expect(load(await xlsxOf({ sheets: [sheet] }), 'a.xlsx')).rejects.toEqual(
      code('unreadable'),
    );
  });

  it('refuses more cells than it holds', { timeout: 60_000 }, async () => {
    const csv = new TextEncoder().encode('1,2,3,4,5,6,7,8,9,0\n'.repeat(50_001));
    await expect(load(csv, 'a.csv')).rejects.toEqual(code('too-large'));
    const repeated = await odsOf(
      '<table:table table:name="T"><table:table-row table:number-rows-repeated="100000">' +
        '<table:table-cell table:number-columns-repeated="10000" office:value-type="float" office:value="1"/>' +
        '</table:table-row></table:table>',
    );
    await expect(load(repeated, 'a.ods')).rejects.toEqual(code('too-large'));
    const many = data(row(1, '<c r="A1"/>'.repeat(2_000_001)));
    await expect(load(await xlsxOf({ sheets: [many] }), 'a.xlsx')).rejects.toEqual(
      code('too-large'),
    );
  });

  it('refuses a zip that would unpack to too much, or lies about it', async () => {
    const patch = async (size: number) => {
      const zipped = await zipOf({ 'xl/workbook.xml': 'x'.repeat(1000) });
      const view = new DataView(zipped.buffer);
      let at = zipped.length - 22;
      at = view.getUint32(at + 16, true);
      view.setUint32(at + 24, size, true);
      return zipped;
    };
    await expect(load(await patch(400 * 2 ** 20), 'a.xlsx')).rejects.toEqual(code('too-large'));
    await expect(load(await patch(10), 'a.xlsx')).rejects.toEqual(code('unreadable'));
  });

  it('refuses a file over the size limit before reading it', async () => {
    const huge = { size: 31 * 2 ** 20 } as Blob;
    await expect(read(huge, 'a.csv')).rejects.toEqual(code('too-large'));
  });
});

/** A worker that starts, takes the job, and answers with whatever `reply` gives. */
function stubWorker(reply?: () => unknown) {
  const terminated = vi.fn();
  class Stub {
    onmessage?: (event: { data: unknown }) => void;
    constructor() {
      queueMicrotask(() => this.onmessage?.({ data: { lock: null } }));
    }
    postMessage() {
      if (reply) queueMicrotask(() => this.onmessage?.({ data: reply() }));
    }
    terminate = terminated;
  }
  vi.stubGlobal('Worker', Stub);
  return terminated;
}

describe('the worker', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('is the only way: without one, reading and writing are refused', async () => {
    await expect(read(new Blob(['a']), 'a.csv')).rejects.toEqual(code('unsupported'));
    await expect(writeInWorker(emptyWorkbook(), 'csv')).rejects.toEqual(code('unsupported'));
  });

  it('gives its result and is ended', async () => {
    const terminated = stubWorker(() => ({ result: emptyWorkbook() }));
    await expect(read(new Blob(['a']), 'a.csv')).resolves.toEqual(emptyWorkbook());
    expect(terminated).toHaveBeenCalledOnce();
  });

  it('is ended when a job takes too long', async () => {
    vi.useFakeTimers();
    const terminated = stubWorker();
    const done = expect(read(new Blob(['a']), 'a.csv')).rejects.toMatchObject({
      code: 'too-large',
      message: 'This file took too long to open',
    });
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(terminated).toHaveBeenCalledOnce();
  });

  it('is given up on when it never starts', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'Worker',
      class {
        terminate() {}
      },
    );
    const done = expect(read(new Blob(['a']), 'a.csv')).rejects.toEqual(code('unsupported'));
    await vi.advanceTimersByTimeAsync(10_000);
    await done;
  });
});

describe('aborting', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects at once when already aborted', async () => {
    await expect(read(new Blob(['a']), 'a.csv', AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('rejects when aborted while reading, and ends the worker', async () => {
    const terminated = stubWorker();
    const controller = new AbortController();
    const done = read(new Blob(['a']), 'a.csv', controller.signal);
    controller.abort();
    await expect(done).rejects.toMatchObject({ name: 'AbortError' });
    expect(terminated).toHaveBeenCalledOnce();
  });
});

describe('nothing is fetched', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads and writes linked content without touching the network', async () => {
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    const sheet =
      data(row(1, '<c r="A1"><f>HYPERLINK("http://example.com","x")</f><v>0</v></c>')) +
      '<hyperlinks><hyperlink ref="A1" r:id="rId1"/></hyperlinks>';
    const book = await load(await xlsxOf({ sheets: [sheet] }), 'a.xlsx');
    for (const format of ['xlsx', 'html', 'json'] as const) await write(book, format);
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe('web page and JSON', () => {
  it('escapes everything and can run nothing', async () => {
    let book = setCell(emptyWorkbook(), 0, 0, 0, '<script>alert(1)</script>');
    book = setCell(book, 0, 1, 0, '"&\'');
    const html = await (await write(book, 'html')).text();
    expect(html).not.toContain('<script');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain("default-src 'none'");
  });

  it('keys rows by the first one when it looks like a header', async () => {
    const book = pasteCells(emptyWorkbook(), 0, { row: 0, col: 0 }, [
      ['__proto__', 'constructor', 'when', 'n'],
      ['a', '', '2026-12-29', '=1/0'],
    ]);
    const out = JSON.parse(await (await write(book, 'json')).text()) as unknown[];
    expect(JSON.stringify(out)).toBe(
      '[{"__proto__":"a","constructor":null,"when":"2026-12-29","n":"#DIV/0!"}]',
    );
  });

  it.each([
    [
      'a number in the first row',
      [
        ['1', 'b'],
        ['2', 'c'],
      ],
    ],
    [
      'a repeated name',
      [
        ['a', 'a'],
        ['1', '2'],
      ],
    ],
    [
      'an empty name',
      [
        ['a', ''],
        ['1', '2'],
      ],
    ],
    ['one row', [['a', 'b']]],
  ])('writes arrays when there is %s', async (_, values) => {
    const book = pasteCells(emptyWorkbook(), 0, { row: 0, col: 0 }, values);
    const out = JSON.parse(await (await write(book, 'json')).text()) as unknown[][];
    expect(out).toHaveLength(values.length);
    expect(Array.isArray(out[0])).toBe(true);
  });
});
