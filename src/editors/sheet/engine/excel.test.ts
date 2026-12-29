// @vitest-environment node
// Files the real Excel wrote (build 16.0.20625), one workbook in each format: names, a table, a
// link to another file, a range across sheets, an array formula, shared formulas and dates.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { display, getCell, type Cell, type Workbook } from '.';
import { eachCell } from './cells';
import { readBook, writeBook } from './io';
import { cellName, colIndex } from './refs';

const load = async (name: string) =>
  readBook(
    new Uint8Array(readFileSync(new URL(`./excel/${name}`, import.meta.url))).slice().buffer,
    name,
  );

const at = (book: Workbook, sheet: string, name: string) => {
  const [, col, row] = /^([A-Z]+)(\d+)$/.exec(name)!;
  const found = book.sheets.find((each) => each.name === sheet)!;
  return getCell(found, Number(row) - 1, colIndex(col!));
};

/** The formulas that keep the file's result because ours could not be trusted to match it. */
function kept(book: Workbook) {
  const list: string[] = [];
  for (const sheet of book.sheets) {
    eachCell(sheet, (cell: Cell, row, col) => {
      if (cell.unsupported) list.push(`${sheet.name}!${cellName(row, col)}`);
    });
  }
  return list.sort();
}

const COMMON = ['Data!C1', 'Data!D1', 'Data!F1', 'Data!F2'];
const TABLE = ['Tables!C2', 'Tables!C3', 'Tables!C4', 'Tables!E1'];

describe.each<[string, string[]]>([
  ['excel.xlsx', [...COMMON, ...TABLE]],
  ['excel.xlsb', [...COMMON, ...TABLE]],
  // These two hold a table's formulas as ordinary references.
  ['excel.xls', COMMON],
  ['excel.ods', COMMON],
])('%s', (name, unsupported) => {
  it('keeps the file’s results for what is not evaluated, and no others', async () => {
    const book = await load(name);
    expect(kept(book)).toEqual(unsupported);
    const values = (sheet: string, cells: string[]) =>
      cells.map((cell) => at(book, sheet, cell)?.value);
    expect(values('Data', ['B1', 'B5', 'C1', 'D1', 'D3', 'F1', 'F2'])).toEqual([
      2, 10, 6, 10, 30, 18, 198,
    ]);
    expect(values('Data', ['F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9'])).toEqual([
      60,
      6,
      'yes1',
      12,
      '2026-12-29',
      15,
      'a&amp;b _x000D_ 1',
    ]);
    expect(values('Tables', ['C2', 'C4', 'E1'])).toEqual([5, 10, 22.5]);
  });

  it('shows dates and formats as Excel does', async () => {
    const book = await load(name);
    const shown = (cell: string) => display(at(book, 'Data', cell), book);
    expect([shown('E1'), shown('E2'), shown('E4'), shown('E5')]).toEqual([
      '12/29/2026',
      '12/29/2026 18:00',
      '36:00.0',
      '1,234.50 kg',
    ]);
  });

  it('saves as .xlsx without what a new file cannot hold', async () => {
    const book = await load(name);
    const file = await writeBook(book, 'xlsx');
    const back = await readBook(await file.arrayBuffer(), 'a.xlsx');
    // The linked file and the name are not carried: their formulas are saved as results.
    expect(at(back, 'Data', 'C1')).toEqual({ value: 6 });
    expect(at(back, 'Data', 'F2')).toEqual({ value: 198 });
    expect(at(back, 'Data', 'F1')).toMatchObject({ value: 18, unsupported: true });
    expect(at(back, 'Data', 'D1')).toMatchObject({ value: 10, array: 'D1:D3' });
    expect(at(back, 'Tables', 'E1')?.value).toBe(22.5);
    expect(at(back, 'Data', 'F9')?.value).toBe('a&amp;b _x000D_ 1');
    for (const sheet of back.sheets) {
      eachCell(sheet, (cell) => expect(cell.formula ?? '').not.toMatch(/[[|]|SH33|#REF|Rate/));
    }
  });
});
