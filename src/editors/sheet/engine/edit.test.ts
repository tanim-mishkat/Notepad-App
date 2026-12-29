// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  addSheet,
  clearRange,
  deleteCols,
  deleteRows,
  deleteSheet,
  display,
  emptyWorkbook,
  fill,
  getCell,
  inputOf,
  insertCols,
  insertRows,
  moveSheet,
  pasteCells,
  renameSheet,
  setCell,
  setColWidth,
  sheetNameProblem,
  sortRange,
  type Workbook,
} from '.';

const grid = (rows: string[][], book = emptyWorkbook()) =>
  pasteCells(book, 0, { row: 0, col: 0 }, rows);

/** The sheet's rows as the edit box would show them. */
function inputs(book: Workbook, sheet = 0) {
  const data = book.sheets[sheet]!;
  return Array.from({ length: data.rows }, (_, r) =>
    Array.from({ length: data.cols }, (_, c) => inputOf(getCell(data, r, c), book)),
  );
}

const column = (book: Workbook, col = 0) => inputs(book).map((row) => row[col] ?? '');

const code = (code: string) => expect.objectContaining({ code });

describe('rows and columns', () => {
  const book = () => {
    const base = grid([
      ['1', '=A1+A3'],
      ['2', '=SUM(A1:A3)'],
      ['3', '=$A$2'],
    ]);
    const sheet = {
      ...base.sheets[0]!,
      merges: [{ r0: 1, c0: 2, r1: 2, c1: 3 }],
      frozenRows: 2,
      frozenCols: 1,
      colWidths: { 0: 50, 1: 90 },
    };
    return { ...base, sheets: [sheet] };
  };

  it('moves cells, references, merges and frozen panes when rows are inserted', () => {
    const next = insertRows(book(), 0, 1, 2);
    expect(column(next, 1)).toEqual(['=A1+A5', '', '', '=SUM(A1:A5)', '=$A$4']);
    expect(next.sheets[0]!.merges).toEqual([{ r0: 3, c0: 2, r1: 4, c1: 3 }]);
    expect(next.sheets[0]!.frozenRows).toBe(4);
    expect(getCell(next.sheets[0]!, 3, 1)!.value).toBe(6);
  });

  it('shrinks ranges and breaks references to deleted rows', () => {
    const next = deleteRows(book(), 0, 1);
    expect(column(next, 1)).toEqual(['=A1+A2', '=#REF!']);
    expect(next.sheets[0]!.frozenRows).toBe(1);
    expect(next.sheets[0]!.merges).toEqual([{ r0: 1, c0: 2, r1: 1, c1: 3 }]);
    const gone = deleteRows(grid([['1'], ['=SUM(A1:A1)']]), 0, 0);
    expect(column(gone)).toEqual(['=SUM(#REF!)']);
    expect(getCell(gone.sheets[0]!, 0, 0)!.error).toBe('#REF!');
  });

  it('moves columns, their widths and whole-column references', () => {
    const next = insertCols(grid([['1', '=SUM(A:A)', '=SUM(1:1)']], book()), 0, 0);
    expect(inputs(next)[0]!.slice(1, 4)).toEqual(['1', '=SUM(B:B)', '=SUM(1:1)']);
    expect(next.sheets[0]!.colWidths).toEqual({ 1: 50, 2: 90 });
    expect(next.sheets[0]!.frozenCols).toBe(2);
    const back = deleteCols(next, 0, 0, 2);
    expect(back.sheets[0]!.colWidths).toEqual({ 0: 90 });
    expect(inputs(back)[0]![0]).toBe('=SUM(#REF!)');
  });

  it('follows references from other sheets, and leaves theirs alone', () => {
    let next = addSheet(grid([['1'], ['2']]), 'Other');
    next = setCell(next, 1, 0, 0, '=Sheet1!A2+A2');
    next = insertRows(next, 0, 0);
    expect(inputs(next, 1)).toEqual([['=Sheet1!A3+A2']]);
  });

  it('refuses to push cells off the sheet', () => {
    const full = setCell(emptyWorkbook(), 0, 1_048_575, 0, 'last');
    expect(() => insertRows(full, 0, 0)).toThrowError(code('too-large'));
    expect(() => insertRows(full, 0, -1)).toThrowError(code('invalid'));
  });
});

describe('sheets', () => {
  it('adds, renames, moves and deletes, keeping formulas pointed right', () => {
    let book = addSheet(emptyWorkbook());
    expect(book.sheets.map((s) => s.name)).toEqual(['Sheet1', 'Sheet2']);
    book = setCell(book, 1, 0, 0, '5');
    book = setCell(book, 0, 0, 0, '=Sheet2!A1*2');
    book = renameSheet(book, 1, '2026');
    expect(inputs(book)).toEqual([["='2026'!A1*2"]]);
    book = moveSheet(book, 1, 0);
    expect(book.sheets.map((s) => s.name)).toEqual(['2026', 'Sheet1']);
    expect(getCell(setCell(book, 0, 0, 0, '7').sheets[1]!, 0, 0)!.value).toBe(14);
    book = deleteSheet(book, 0);
    expect(inputs(book)).toEqual([['=#REF!*2']]);
    expect(() => deleteSheet(book, 0)).toThrowError(code('invalid'));
  });

  it('refuses names that Excel would not open', () => {
    const book = addSheet(emptyWorkbook(), 'Ünïcode 名前');
    for (const name of ['', '  ', 'a'.repeat(32), 'a/b', 'a[1]', "'a", 'History', 'sheet1']) {
      expect(sheetNameProblem(book, name), name).toBeTypeOf('string');
      expect(() => renameSheet(book, 1, name)).toThrowError(code('invalid'));
    }
    expect(sheetNameProblem(book, 'a'.repeat(31))).toBeUndefined();
    expect(sheetNameProblem(book, "Bob's")).toBeUndefined();
    expect(sheetNameProblem(book, 'SHEET1', 0)).toBeUndefined();
  });

  it('takes a sheet named after an object property', () => {
    let book = addSheet(emptyWorkbook(), '__proto__');
    book = setCell(book, 0, 0, 0, '=__proto__!A1+1');
    book = setCell(book, 1, 0, 0, '1');
    expect(getCell(book.sheets[0]!, 0, 0)!.value).toBe(2);
  });
});

describe('paste, clear and widths', () => {
  it('shifts relative references when the source is given', () => {
    const book = grid([['1', '2']]);
    const pasted = pasteCells(book, 0, { row: 2, col: 1 }, [['=A1+$B$1', 'x']], { row: 0, col: 2 });
    expect(inputs(pasted)[2]).toEqual(['', '=#REF!+$B$1', 'x']);
    const plain = pasteCells(book, 0, { row: 1, col: 0 }, [['=A1']]);
    expect(inputs(plain)[1]![0]).toBe('=A1');
  });

  it('clears values and keeps formats', () => {
    const book = grid([['50%', 'a', '=A1']]);
    const cleared = clearRange(book, 0, { r0: 0, c0: 0, r1: 5, c1: 1 });
    expect(getCell(cleared.sheets[0]!, 0, 0)).toEqual({ value: null, format: '0%' });
    expect(getCell(cleared.sheets[0]!, 0, 1)).toBeUndefined();
    expect(getCell(cleared.sheets[0]!, 0, 2)!.value).toBe(0);
  });

  it('sets and removes a column width without touching cells', () => {
    const book = setColWidth(grid([['1']]), 0, 0, 120.4);
    expect(book.sheets[0]!.colWidths).toEqual({ 0: 120 });
    expect(setColWidth(book, 0, 0, undefined).sheets[0]!.colWidths).toEqual({});
  });
});

describe('fill', () => {
  const down = (values: string[], rows: number) => {
    const book = grid(values.map((value) => [value]));
    const source = { r0: 0, c0: 0, r1: values.length - 1, c1: 0 };
    return column(fill(book, 0, source, { ...source, r1: rows - 1 }));
  };

  it.each<[string, string[], string[]]>([
    ['copies a lone number', ['5'], ['5', '5', '5']],
    ['continues numbers', ['1', '3'], ['1', '3', '5', '7']],
    ['continues decimals', ['0.1', '0.2'], ['0.1', '0.2', '0.3', '0.4']],
    ['counts days from a date', ['2026-12-30'], ['2026-12-30', '2026-12-31', '2027-01-01']],
    ['steps by months', ['2026-11-15', '2026-12-15'], ['2026-11-15', '2026-12-15', '2027-01-15']],
    ['repeats texts', ['a', 'b'], ['a', 'b', 'a', 'b', 'a']],
    ['repeats uneven numbers', ['1', '2', '5'], ['1', '2', '5', '1', '2']],
    ['shifts formulas', ['=B1*2'], ['=B1*2', '=B2*2', '=B3*2']],
  ])('%s', (_, source, expected) => {
    expect(down(source, expected.length)).toEqual(expected);
  });

  it('goes up and sideways', () => {
    const book = pasteCells(emptyWorkbook(), 0, { row: 2, col: 0 }, [['3'], ['4']]);
    const up = fill(book, 0, { r0: 2, c0: 0, r1: 3, c1: 0 }, { r0: 0, c0: 0, r1: 3, c1: 0 });
    expect(column(up)).toEqual(['1', '2', '3', '4']);
    const right = fill(
      grid([['=A$2']]),
      0,
      { r0: 0, c0: 0, r1: 0, c1: 0 },
      {
        r0: 0,
        c0: 0,
        r1: 0,
        c1: 2,
      },
    );
    expect(inputs(right)[0]).toEqual(['=A$2', '=B$2', '=C$2']);
    expect(() =>
      fill(book, 0, { r0: 0, c0: 0, r1: 0, c1: 0 }, { r0: 0, c0: 0, r1: 1, c1: 1 }),
    ).toThrowError(code('invalid'));
  });
});

describe('sort', () => {
  const book = () =>
    grid([
      ['name', 'n'],
      ['c', '3'],
      ['none', ''],
      ['a', '1'],
      ['text', 'zz'],
      ['b', '=1+1'],
    ]);
  const range = { r0: 0, c0: 0, r1: 5, c1: 1 };

  it('orders rows, numbers before text and blanks last, either way', () => {
    const asc = sortRange(book(), 0, range, 1, 'asc', true);
    expect(column(asc)).toEqual(['name', 'a', 'b', 'c', 'text', 'none']);
    const desc = sortRange(book(), 0, range, 1, 'desc', true);
    expect(column(desc)).toEqual(['name', 'text', 'c', 'b', 'a', 'none']);
    expect(display(getCell(asc.sheets[0]!, 2, 1), asc)).toBe('2');
  });

  it('keeps each row reading its own cells', () => {
    const sorted = sortRange(
      grid([
        ['2', '=A1*10'],
        ['1', '=A2*10'],
      ]),
      0,
      { r0: 0, c0: 0, r1: 1, c1: 1 },
      0,
      'asc',
      false,
    );
    expect(inputs(sorted)).toEqual([
      ['1', '=A1*10'],
      ['2', '=A2*10'],
    ]);
  });

  it('refuses merged cells', () => {
    const base = book();
    const merged = {
      ...base,
      sheets: [{ ...base.sheets[0]!, merges: [{ r0: 1, c0: 0, r1: 2, c1: 0 }] }],
    };
    expect(() => sortRange(merged, 0, range, 0, 'asc', true)).toThrowError(code('invalid'));
  });
});
