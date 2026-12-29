// @vitest-environment node
// One test or more for each way the engine was once found to differ from Excel.
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { addSheet, emptyWorkbook, getCell, pasteCells, recalc, renameSheet, setCell } from '.';
import type { Cell, Workbook, WriteFormat } from '.';
import { tuning } from './calc';
import { newSheet, putCell } from './cells';
import { display, formatNumber } from './format';
import { odsOf, xlsxOf } from './fixtures';
import { readBook, writeBook } from './io';
import { fromOpenFormula } from './odsFormula';
import { classify, savedAs } from './xlsxFormula';
import { unzip, zip } from './zip';

/**
 * Fails, and does not hang the run, if `work` never gives up the thread. A test timeout cannot
 * interrupt a synchronous loop; this can.
 */
const bounded = <T>(work: () => T, ms = 5000): T =>
  runInNewContext('work()', { work }, { timeout: ms }) as T;

const bytes = (text: string) => new TextEncoder().encode(text);

/**
 * For work done after an await, which `bounded` cannot stop: the inputs are small enough to
 * end, and it must end soon.
 */
async function quickly<T>(work: () => Promise<T>, ms = 1500): Promise<T> {
  const started = performance.now();
  const done = await work();
  expect(performance.now() - started).toBeLessThan(ms);
  return done;
}

const load = async (content: Uint8Array<ArrayBuffer> | Blob | string, name: string) =>
  readBook(await new Blob([content]).arrayBuffer(), name);

const roundTrip = async (book: Workbook, format: WriteFormat) =>
  load(await writeBook(book, format), `a.${format}`);

/** The text of one part of a written file. */
async function part(book: Workbook, format: 'xlsx' | 'ods', name: string) {
  const file = new Uint8Array(await (await writeBook(book, format)).arrayBuffer());
  return new TextDecoder().decode((await unzip(file)).get(name));
}

/** A workbook holding the cells, by address, of one sheet. */
function sheetOf(cells: Record<string, Cell['value'] | Cell>): Workbook {
  const sheet = newSheet('Sheet1');
  for (const [name, content] of Object.entries(cells)) {
    const { r, c } = XLSX.utils.decode_cell(name);
    putCell(sheet, r, c, content && typeof content === 'object' ? content : { value: content });
  }
  return { sheets: [sheet] };
}

const at = (book: Workbook, name: string, sheet = 0) => {
  const { r, c } = XLSX.utils.decode_cell(name);
  return getCell(book.sheets[sheet]!, r, c);
};

const result = (book: Workbook, name: string) => at(book, name)?.error ?? at(book, name)?.value;

/** What `formula` gives in a sheet of `cells`. */
function evaluate(formula: string, cells: Record<string, Cell['value'] | Cell> = {}) {
  return result(setCell(sheetOf(cells), 0, 0, 25, `=${formula}`), 'Z1');
}

const column = (values: Cell['value'][], letter = 'A') =>
  Object.fromEntries(values.map((value, i) => [`${letter}${i + 1}`, value]));

describe('files Excel can open', () => {
  it('refuses .xls for text its writer cannot split, instead of looping', async () => {
    const book = sheetOf({ A1: 'x'.repeat(4111) });
    await expect(bounded(() => writeBook(book, 'xls'), 2000)).rejects.toThrow('Save as .xlsx');
  });

  it.each([255, 256, 4100])('keeps a text of %d characters in .xls whole', async (length) => {
    const back = await roundTrip(sheetOf({ A1: 'é'.repeat(length), A2: 'short' }), 'xls');
    expect([result(back, 'A1'), result(back, 'A2')]).toEqual(['é'.repeat(length), 'short']);
  });

  it.each([
    'SUM(A1;A2)',
    '1 2',
    '1.2.3',
    '$A',
    '@A1',
    '{A1}',
    'R1C1',
    'Sheet1!',
    '1:foo',
    'PI(1)',
    `SUM(${'1,'.repeat(255)}1)`,
    `${'1+'.repeat(4100)}1`,
    '#SPILL!',
    '#CIRC!',
    '#CALC!',
    '{1,2;3}',
    'SUM(',
    '"\ud800"&',
  ])('writes the typed %j as text', async (formula) => {
    const book = setCell(emptyWorkbook(), 0, 0, 0, `=${formula}`);
    expect(classify(formula)).toBe('invalid');
    const back = await roundTrip(book, 'xlsx');
    expect(at(back, 'A1')).toEqual({ value: `=${formula}`.replace(/\ud800/, '\ufffd') });
  });

  // Past Excel's limits but worked out here: the number is worth more than the text.
  it.each<[string, Cell['value']]>([
    [`"${'x'.repeat(256)}"`, 'x'.repeat(256)],
    [`${'ABS('.repeat(70)}1${')'.repeat(70)}`, 1],
    ['SUM(1,\t2)', 3],
  ])('writes the typed %j as what it came to', async (formula, value) => {
    const book = setCell(emptyWorkbook(), 0, 0, 0, `=${formula}`);
    expect(classify(formula)).toBe('invalid');
    expect(at(await roundTrip(book, 'xlsx'), 'A1')).toEqual({ value });
  });

  it.each([
    ['SORT(A1:A3)', '_xlfn._xlws.SORT(A1:A3)'],
    ['XLOOKUP(1,A1:A3,A1:A3)', '_xlfn.XLOOKUP(1,A1:A3,A1:A3)'],
    ['LET(x,A1,x+1)', '_xlfn.LET(_xlpm.x,A1,_xlpm.x+1)'],
    ['STDEV.S(A1:A3)', '_xlfn.STDEV.S(A1:A3)'],
    ['SUM((A1,A2))', 'SUM((A1,A2))'],
    ['SUM(A1:A3 A2:B2)', 'SUM(A1:A3 A2:B2)'],
    ['SUM({1,2;3,4})', 'SUM({1,2;3,4})'],
  ])('writes the typed %s as a formula', async (formula, stored) => {
    const book = setCell(emptyWorkbook(), 0, 0, 2, `=${formula}`);
    const xml = await part(book, 'xlsx', 'xl/worksheets/sheet1.xml');
    expect(xml).toContain(`<f>${stored}</f>`);
    expect(at(await roundTrip(book, 'xlsx'), 'C1')?.formula).toBe(formula);
  });

  it('writes a formula that points elsewhere, or uses a lost name, as its value', () => {
    const cell = (formula: string, value: Cell['value'] = 7): Cell => ({ formula, value });
    for (const formula of [
      '[1]Prices!$A$1*2',
      "'[ext.xlsx]Prices'!A1",
      '[1]!Rate',
      'SUM(Sales[Total])',
      'Table1[#?Current]*2',
      'SH33TJSSRC355!$A$1*2',
      'cmd|" /C calc"!A0',
      'Rate*2',
    ]) {
      expect(savedAs(cell(formula)), formula).toBe('value');
    }
    expect(savedAs(cell('SUM(A1:A3)'))).toBe('formula');
    // Excel also answers `#NAME?` for a name it lacks.
    expect(savedAs({ formula: 'Nope+1', value: null, error: '#NAME?' })).toBe('formula');
  });

  it('does not make a sheet of what an .ods caches from another file', async () => {
    const link = "'file:///C:/x/ext.xlsx'#";
    const file = await odsOf(
      `<table:table table:name="Here"><table:table-row><table:table-cell table:formula="of:=[${link.replaceAll("'", '&apos;')}$Sheet.$A$1]*2" office:value-type="float" office:value="198"/></table:table-row></table:table>` +
        `<table:table table:name="${link.replaceAll("'", '&apos;')}Sheet"><table:table-row><table:table-cell office:value-type="float" office:value="99"/></table:table-row></table:table>`,
    );
    const book = await load(file, 'a.ods');
    expect(book.sheets.map((sheet) => sheet.name)).toEqual(['Here']);
    expect(at(book, 'A1')).toMatchObject({ value: 198, unsupported: true });
    expect(at(await roundTrip(book, 'xlsx'), 'A1')).toEqual({ value: 198 });
  });
});

describe('files that once hung or exhausted memory', () => {
  // Five million cells.
  const span = 'A1:AX100000';

  it('ignores a hyperlink over millions of cells in an .xlsx', async () => {
    const file = await xlsxOf({
      sheets: [
        `<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData><hyperlinks><hyperlink ref="${span}" location="Sheet1!A1"/></hyperlinks>`,
      ],
    });
    const book = await quickly(() => load(file, 'a.xlsx'));
    expect(result(book, 'A1')).toBe(1);
    expect(at(book, 'AX100000')).toBeUndefined();
  });

  it('ignores one in an .xlsb', async () => {
    const sheet = XLSX.utils.aoa_to_sheet([['x']]);
    sheet['A1'].l = { Target: 'https://example.com' };
    const workbook = XLSX.utils.book_new(sheet);
    const raw = XLSX.write(workbook, { type: 'array', bookType: 'xlsb' }) as ArrayBuffer;
    const entries = await unzip(new Uint8Array(raw));
    const data = entries.get('xl/worksheets/sheet1.bin')!;
    // `BrtHLink` is record 494: stretch the range it covers.
    let patched = 0;
    for (let i = 0; i < data.length;) {
      let id = data[i++]!;
      if (id & 0x80) id = (id & 0x7f) | ((data[i++]! & 0x7f) << 7);
      let length = 0;
      for (let shift = 0; shift < 28; shift += 7) {
        const byte = data[i++]!;
        length |= (byte & 0x7f) << shift;
        if (!(byte & 0x80)) break;
      }
      if (id === 494) {
        const view = new DataView(data.buffer, data.byteOffset + i);
        view.setInt32(4, 99_999, true);
        view.setInt32(12, 49, true);
        patched++;
      }
      i += length;
    }
    expect(patched).toBe(1);
    const file = await zip(entries);
    const book = await quickly(() => load(file, 'a.xlsb'), 800);
    expect(at(book, 'AX100000')).toBeUndefined();
  });

  it('reads a huge HTML span without visiting every cell of it', async () => {
    const row = '<tr><td colspan="16384" rowspan="1048576">x';
    const html = `<html><table>${row.repeat(80)}</table>`;
    const book = await quickly(() => load(html, 'a.xls'));
    expect(result(book, 'A1')).toBe('x');
  });

  it('multiplies and searches only the cells there are', () => {
    const book = sheetOf({
      XFD1048576: 1,
      A1048576: 'q',
      B1: { value: null, formula: 'SUMPRODUCT(C1:XFD1048576)' },
      ...Object.fromEntries(
        Array.from({ length: 300 }, (_, i) => [
          `C${i + 2}`,
          { value: null, formula: 'MATCH("q",A:A,0)' },
        ]),
      ),
    });
    const done = bounded(() => recalc(book));
    expect(result(done, 'C2')).toBe(1_048_576);
  });

  it('reads and writes a long run of spaces in a delimited file in linear time', async () => {
    const field = `-1${' '.repeat(300_000)}x`;
    // Read at once, with no await before the work, so that the bound can stop it.
    const book = await bounded(() => readBook(bytes(field).buffer, 'a.csv'), 3000);
    expect(result(book, 'A1')).toBe(field);
    await bounded(() => writeBook(book, 'csv'), 3000);
  });
});

describe('large sheets', () => {
  const fill = (rows: number, cells: (r: number) => Record<number, Cell>) => {
    const sheet = newSheet('Sheet1');
    for (let r = 0; r < rows; r++) {
      for (const [col, cell] of Object.entries(cells(r))) putCell(sheet, r, Number(col), cell);
    }
    return { sheets: [sheet] };
  };
  const of = (formula: string) => ({ value: null, formula });

  // Each took seconds when every formula walked its whole range.
  it.each<[string, Workbook, string, number]>([
    [
      'COUNTIF over a column',
      fill(10_000, (r) => ({ 0: { value: r % 97 }, 1: of(`COUNTIF(A:A,A${r + 1})`) })),
      'B1',
      104,
    ],
    [
      'exact VLOOKUP',
      fill(10_000, (r) => ({
        0: { value: `k${r}` },
        1: { value: r },
        3: of(`VLOOKUP("k${(r * 7919) % 10_000}",$A$1:$B$10000,2,FALSE)`),
      })),
      'D2',
      7919,
    ],
    [
      'a running total',
      fill(20_000, (r) => ({ 0: { value: 1 }, 1: of(`SUM($A$1:A${r + 1})`) })),
      'B20000',
      20_000,
    ],
  ])('recalculates %s quickly', (_, book, name, value) => {
    expect(
      result(
        bounded(() => recalc(book), 4000),
        name,
      ),
    ).toBe(value);
  });

  it('gives with its caches what it gives without', () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    const pick = <T>(items: T[]) => items[random(items.length)]!;
    const inputs = ['1', '2', '-2', '0.1', '0.2', '-0.3', 'a', 'A', 'b*', '', 'TRUE', "'1", '=1/0'];
    const range = () => `$A$${1 + random(5)}:$A$${40 + random(20)}`;
    const formulas = [
      () => `SUM(${range()})`,
      () => `AVERAGE(${range()})`,
      () => `MATCH(A${1 + random(60)},${range()},0)`,
      () => `VLOOKUP(${pick(['1', '"a"', '"b*"', 'TRUE', '2'])},$A$1:$B$60,2,FALSE)`,
      () =>
        `COUNTIF(${range()},${pick(['1', '"a"', '">0"', '"<>a"', 'A3', '"b~*"', '"?"', '""'])})`,
      () => `SUMIF($A$1:$A$60,${pick(['1', '"a"', '"<1"', 'A2'])},$B$1:$B$60)`,
      () => `MATCH(${pick(['1', '"a"', '-5'])},${range()})`,
    ];
    let book = fill(60, () => ({ 0: { value: 1 } }));
    for (let r = 0; r < 60; r++) {
      book = setCell(book, 0, r, 0, pick(inputs));
      book = setCell(book, 0, r, 1, String(random(10)));
      book = setCell(book, 0, r, 2, `=${pick(formulas)()}`);
    }
    const values = (of: Workbook) => Array.from({ length: 60 }, (_, r) => result(of, `C${r + 1}`));
    for (let edit = 0; edit < 150; edit++) {
      const row = random(60);
      book = setCell(book, 0, row, random(2), pick(inputs));
      const fresh: Workbook = { sheets: [book.sheets[0]!] };
      tuning.caches = false;
      try {
        expect(values(book), `edit ${edit}`).toEqual(values(recalc(fresh)));
      } finally {
        tuning.caches = true;
      }
    }
  });
});

describe('references', () => {
  it.each(['বিক্রয়', 'बिक्री', 'ยอดขาย', 'مُبيعات', 'Sốliệu'])(
    'follows a sheet named %s, written without quotes',
    (name) => {
      let book = renameSheet(addSheet(emptyWorkbook()), 1, name);
      book = setCell(book, 1, 0, 0, '5');
      book = setCell(book, 0, 0, 0, `=SUM(${name}!A1:A5)`);
      expect(result(book, 'A1')).toBe(5);
      expect(at(renameSheet(book, 1, 'New'), 'A1')?.formula).toBe('SUM(New!A1:A5)');
    },
  );

  it('does not read a range across sheets as one on the first of them', () => {
    expect(fromOpenFormula('of:=SUM([$Data.A1:$Hidden.A1])')).toBe('SUM(Data:Hidden!A1:A1)');
  });
});

describe('numbers', () => {
  const columnOfMoney = column([100.1, 200.2, -300.3]);

  it('makes a sum that cancels out zero', () => {
    expect(evaluate('SUM(A1:A3)', columnOfMoney)).toBe(0);
    expect(evaluate('SUM(A1:A3)=0', columnOfMoney)).toBe(true);
  });

  it('snaps to zero only when adding is the last thing a formula does', () => {
    expect(evaluate('0.1+0.2-0.3')).toBe(0);
    expect(evaluate('(0.1+0.2-0.3)=0')).toBe(false);
  });

  it.each<[string, Cell['value'] | undefined]>([
    ['VALUE("(500)")', -500],
    ['"(500)"*1', -500],
    ['"$1,234.50"+0', 1234.5],
    ['"50%"*2', 1],
    ['VALUE("2026-12-29")', 46385],
    ['IFERROR(VALUE("01/15/2024"),0)', '#LOCALE!'],
    ['ISNUMBER("1/2/2024"+0)', '#LOCALE!'],
    ['COUNTIF(A1:A3,">=2/1/2024")', '#LOCALE!'],
    ['IFERROR(VALUE("abc"),0)', 0],
    ['DATE(1900,2,29)', 60],
    ['TEXT(TRUE,"0")', 'TRUE'],
    ['SUMPRODUCT("2",3)', 0],
    ['100000000000000000000&""', '1E+20'],
    ['0.0000001&""', '0.0000001'],
    ['MOD(10,0.1)', 0.09999999999999945],
    ['ROUND(1.5,-400)', 0],
    ['(-8)^(1/3)', -2],
    ['"ä"<"z"', true],
    ['"A"="a"', true],
    ['LEFT("😀a",1)', '😀'],
    ['RIGHT("a😀b",2)', '😀b'],
    ['MID("a😀b",1,2)', 'a\ufffd'],
    ['MID("a",1E+10,1)', '#VALUE!'],
  ])('gives Excel’s answer for %s', (formula, value) => {
    expect(evaluate(formula)).toBe(value);
  });

  it('takes the first error of a formula, in Excel’s order', () => {
    expect(evaluate('"abc"+A1', { A1: { value: null, error: '#N/A' } })).toBe('#VALUE!');
  });

  it('counts text that only looks like the number as not it', () => {
    const cells = column(['5', 5, 6]);
    expect(evaluate('COUNTIF(A1:A3,"<>5")', cells)).toBe(2);
    expect(evaluate('COUNTIF(A1:A3,"#N/A")', column([null, 1, 2]))).toBe(0);
    expect(evaluate('COUNTIF(A1:A3,">"&B1)', column(['a', 1, 2]))).toBe(0);
  });

  it('matches a blank as zero', () => {
    expect(evaluate('MATCH(B1,A1:A3,0)', column([1, 0, 2]))).toBe(2);
  });

  it('searches by halves, as Excel does', () => {
    expect(evaluate('MATCH(70,A1:A6,-1)', column([90, 70, 70, 50, 30, 10]))).toBe(2);
    // Unsorted: the answer is where halving ends up. A scan would say 7 to the first.
    expect(evaluate('MATCH(10,A1:A7)', column([1, 50, 3, 40, 5, 6, 7]))).toBe(1);
    expect(evaluate('MATCH(10,A1:A7)', column([1, 5, 3, 50, 5, 6, 7]))).toBe(3);
  });

  it('depends on every cell a SUMIF reads, though the sum range is shorter', () => {
    let book = sheetOf(column(['x', 'x', 'x']));
    book = setCell(book, 0, 0, 1, '1');
    book = setCell(book, 0, 0, 3, '=SUMIF(A1:A3,"x",B1)');
    book = setCell(book, 0, 1, 1, '500');
    expect(result(book, 'D1')).toBe(501);
    book = setCell(book, 0, 2, 1, '=D1');
    expect(result(book, 'D1')).toBe('#CIRC!');
  });
});

describe('displayed values', () => {
  it.each<[number, string, string]>([
    [-0.4, '#,##0', '0'],
    [-0.4, '"$"#,##0', '$0'],
    [1.005, '_($* #,##0.00_)', ' $1.01 '],
    [99_999.995, '#,##0.00', '100,000.00'],
    [100, '[<=100]"low";"high"', 'low'],
    [-1234.567, '[>=1000]0.0,"K";0', '-1235'],
    [999_999_999_999_999, '0', '999999999999999'],
    [12_345_678_901_234, '0.00', '12345678901234.00'],
    [46_385, 'm/d/yyyy', '12/29/2026'],
    [0.4, 'mm:ss.0', '36:00.0'],
    [46_385, 'dd.mm.yyyy', '29.12.2026'],
    [46_385, 'yyyy"年"m"月"d"日"', '2026年12月29日'],
    [1234.5, '£#,##0.00', '£1,234.50'],
    [1234.5, '₹#,##0.00', '₹1,234.50'],
    [5, '৳0', '৳5'],
    [0.5, '0.00 %', '50.00 %'],
    [1234.5, '#,##0.##', '1,234.5'],
    [5, 'General" kg"', '5 kg'],
    [5, ';;;', ''],
  ])('shows %d as %s the way Excel does', (value, format, text) => {
    expect(display({ value, format }, emptyWorkbook())).toBe(text);
  });

  it('never throws for a format it cannot read', () => {
    for (const format of ['foo[', '0"', '[', '\\', '*', '_']) {
      expect(() => formatNumber(format, 1.5)).not.toThrow();
    }
  });
});

describe('delimited files', () => {
  it.each([
    1e-7,
    -1e-7,
    1e-20,
    Number('1.2345678901234567e-15'),
    0.1 + 0.2,
    1 / 3,
    123456789012345.6,
    1e20,
    -0,
    -98765.4321,
    5e-12,
  ])('writes %d so that it reads back the same', async (value) => {
    const text = await (await writeBook(sheetOf({ A1: value }), 'csv')).text();
    expect(text).not.toMatch(/e/i);
    expect(result(await load(text, 'a.csv'), 'A1')).toBe(value === 0 ? 0 : value);
  });

  it('keeps blank fields and lines at the end', async () => {
    const text = 'a,b,,\r\n1,,,\r\n,,,\r\n';
    const back = await (await writeBook(await load(text, 'a.csv'), 'csv')).text();
    expect(back.replace(/^\ufeff/, '')).toBe(text);
  });

  it('takes a `sep=` line as the delimiter, not as data', async () => {
    const book = await load('sep=;\r\na;b,c\r\n', 'a.csv');
    expect([result(book, 'A1'), result(book, 'B1')]).toEqual(['a', 'b,c']);
  });

  it('escapes what a number format would have shown as a command', async () => {
    const book = sheetOf({ A1: { value: 5, format: '"+cmd|"0' } });
    expect(await (await writeBook(book, 'csv')).text()).toContain("'+cmd|5");
  });

  it('does not take a picture for text', async () => {
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
    await expect(load(png, 'a.csv')).rejects.toMatchObject({ code: 'unsupported' });
  });
});

describe('what a written file keeps', () => {
  it('keeps text that looks like an escape', async () => {
    const book = sheetOf({ A1: '_x000D_', B1: '_x005F_x000D_' });
    const back = await roundTrip(book, 'xlsx');
    expect([result(back, 'A1'), result(back, 'B1')]).toEqual(['_x000D_', '_x005F_x000D_']);
  });

  it('keeps tabs in .ods text', async () => {
    const book = sheetOf({ A1: 'a\tb\nc' });
    expect(await part(book, 'ods', 'content.xml')).toContain('office:string-value="a&#9;b&#10;c"');
    expect(result(await roundTrip(book, 'ods'), 'A1')).toBe('a\tb\nc');
  });

  it.each([
    '_($* #,##0.00_);_($* (#,##0.00);_($* "-"??_);_(@_)',
    '[<=100]"low";[>500]"high";0',
    '0.00;[Red]-0.00;"zero"',
  ])('keeps the sections of %s in .ods', async (format) => {
    const book = sheetOf({ A1: { value: -5, format } });
    const back = await roundTrip(book, 'ods');
    for (const value of [-600, -5, 0, 5, 600]) {
      expect(formatNumber(at(back, 'A1')!.format!, value)).toBe(formatNumber(format, value));
    }
  });

  it('keeps hidden rows and columns and row heights', async () => {
    const book = sheetOf({ A1: 1, C5: 2 });
    Object.assign(book.sheets[0]!, { hiddenRows: [2], hiddenCols: [1], rowHeights: { 3: 40 } });
    expect((await roundTrip(book, 'xlsx')).sheets[0]).toMatchObject({
      hiddenRows: [2],
      hiddenCols: [1],
      rowHeights: { 3: 40 },
    });
  });

  it('drops a number format Excel would refuse and the later of two overlapping merges', async () => {
    const file = await xlsxOf({
      sheets: [
        '<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData><mergeCells count="3"><mergeCell ref="A2:B3"/><mergeCell ref="B3:C4"/><mergeCell ref="D1:E1"/></mergeCells>',
      ],
    });
    const book = await load(file, 'a.xlsx');
    expect(book.sheets[0]!.merges).toEqual([
      { r0: 0, c0: 3, r1: 0, c1: 4 },
      { r0: 1, c0: 0, r1: 2, c1: 1 },
    ]);
    const odd = await load(
      await writeBook(sheetOf({ A1: { value: 1, format: '0"' } }), 'xlsx'),
      'a.xlsx',
    );
    expect(at(odd, 'A1')?.format).toBeUndefined();
  });

  it('does not carry number formats from one file into the next', async () => {
    const styled = sheetOf({ A1: { value: 1, format: '0.000"x"' } });
    const file = await writeBook(styled, 'xlsx');
    await load(file, 'a.xlsx');
    const plain = await part(sheetOf({ A1: { value: 1, format: '0.0' } }), 'xlsx', 'xl/styles.xml');
    expect(plain).not.toContain('0.000');
  });

  it('reads the value a file holds where ours would differ', async () => {
    const file = await xlsxOf({
      sheets: [
        '<sheetData><row r="1"><c r="A1"><f>1+1</f><v>3</v></c><c r="B1"><f>1+1</f><v>2</v></c><c r="C1"><f>1+1</f></c></row></sheetData>',
      ],
    });
    const book = await load(file, 'a.xlsx');
    expect(at(book, 'A1')).toMatchObject({ value: 3, unsupported: true });
    expect(at(book, 'B1')).toEqual({ value: 2, formula: '1+1' });
    expect(result(book, 'C1')).toBe(2);
    const stale = await xlsxOf({
      sheets: ['<sheetData><row r="1"><c r="A1"><f>1+1</f><v>0</v></c></row></sheetData>'],
      workbook: '<calcPr fullCalcOnLoad="1"/>',
    });
    expect(at(await load(stale, 'a.xlsx'), 'A1')).toEqual({ value: 2, formula: '1+1' });
  });

  it('pastes the same whether or not typed', () => {
    const book = pasteCells(emptyWorkbook(), 0, { row: 0, col: 0 }, [['=SUM(A2;A3)']]);
    expect(at(book, 'A1')).toMatchObject({ formula: 'SUM(A2;A3)', error: expect.any(String) });
    expect(bytes(display(at(book, 'A1'), book)).length).toBeGreaterThan(0);
  });
});
