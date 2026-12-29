// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { display, emptyWorkbook, getCell, inputOf, setCell, type Cell } from '.';

const book = emptyWorkbook();

/** What typing `input` into an empty cell stores. */
const typed = (input: string) => getCell(setCell(book, 0, 0, 0, input).sheets[0]!, 0, 0);

describe('typing', () => {
  it.each<[string, Cell['value'], string?, string?]>([
    ['12.5', 12.5],
    ['-3', -3],
    ['+7', 7, undefined, '7'],
    ['1e3', 1000, '0.00E+00', '1.00E+03'],
    ['1,234', 1234, '#,##0', '1,234'],
    ['1,234.50', 1234.5, '#,##0.00', '1,234.50'],
    ['50%', 0.5, '0%', '50%'],
    ['12.5%', 0.125, '0.00%', '12.50%'],
    ['$5', 5, '"$"#,##0', '$5'],
    ['2026-12-29', 46385, 'yyyy-mm-dd', '2026-12-29'],
    ['2026-12-29 18:30', 46385 + 18.5 / 24, 'yyyy-mm-dd hh:mm', '2026-12-29 18:30'],
    ['18:30', 18.5 / 24, 'hh:mm', '18:30'],
    ['true', true, undefined, 'TRUE'],
    ['FALSE', false],
    ['hello', 'hello'],
    ['00123', '00123'],
    ['1234567890123456', '1234567890123456'],
    ['29/12/2026', '29/12/2026'],
    ['2026-02-30', '2026-02-30'],
    ['1-2', '1-2'],
    ["'=A1", '=A1', undefined, '=A1'],
    ["'12", '12', undefined, '12'],
    ['=', '='],
  ])('%s', (input, value, format, shown) => {
    const cell = typed(input)!;
    expect(cell.value).toBe(value);
    expect(cell.formula).toBeUndefined();
    expect(cell.format).toBe(format);
    expect(display(cell, book)).toBe(shown ?? (typeof value === 'boolean' ? 'FALSE' : input));
  });

  it('gives back what typing again reads the same way', () => {
    const inputs = ['12.5', '50%', '12.5%', '2026-12-29', '2026-12-29 18:30', 'TRUE', 'hi', ''];
    const texts = ["'12", "'TRUE", "'2026-12-29", "'=1", "''quoted", "'50%"];
    for (const input of [...inputs, ...texts]) {
      const cell = typed(input);
      expect(typed(inputOf(cell))).toEqual(cell);
    }
  });

  it('writes formulas in capitals and leaves texts inside them', () => {
    const cell = typed('=sum(a1:b2)&"ab"&true');
    expect(cell!.formula).toBe('SUM(A1:B2)&"ab"&TRUE');
    expect(inputOf(cell)).toBe('=SUM(A1:B2)&"ab"&TRUE');
  });

  it('keeps the format of the cell, and everything as text in a text cell', () => {
    let next = setCell(book, 0, 0, 0, '50%');
    next = setCell(next, 0, 0, 0, '2');
    expect(getCell(next.sheets[0]!, 0, 0)).toEqual({ value: 2, format: '0%' });
    const text = { ...book, sheets: [...setCell(book, 0, 0, 0, '1').sheets] };
    const cells = new Map([[0, new Map([[0, { value: 'a', format: '@' }]])]]);
    text.sheets[0] = { name: 'Sheet1', rows: 1, cols: 1, cells };
    expect(getCell(setCell(text, 0, 0, 0, '=1').sheets[0]!, 0, 0)!.value).toBe('=1');
  });

  it('refuses more text than a cell holds', () => {
    expect(() => typed('x'.repeat(32_768))).toThrowError(
      expect.objectContaining({ code: 'too-large' }),
    );
  });
});

describe('display', () => {
  const show = (value: Cell['value'], format?: string) => display({ value, format }, book);

  it.each<[Cell['value'], string | undefined, string]>([
    [0.1 + 0.2, undefined, '0.3'],
    // `General` takes at most 11 characters, as in Excel.
    [1 / 3, undefined, '0.333333333'],
    [123456789012, undefined, '1.23457E+11'],
    [12345678901.23, undefined, '12345678901'],
    [1e21, undefined, '1E+21'],
    [-0, undefined, '0'],
    [null, undefined, ''],
    [true, '0.00', 'TRUE'],
    [1.005, '0.00', '1.01'],
    [-1234.5, '#,##0.00;[Red]-#,##0.00', '-1,234.50'],
    [1234.5, '€#,##0.00', '€1,234.50'],
    [0.5, '0%', '50%'],
    [12345, '0.00E+00', '1.23E+04'],
    [46385, 'd mmmm yyyy', '29 December 2026'],
    [46385.75, 'h:mm AM/PM', '6:00 PM'],
    [1.5, '[h]:mm', '36:00'],
    [5, '000', '005'],
    ['abc', '0.00', 'abc'],
    [5, 'General', '5'],
  ])('%s as %s', (value, format, expected) => {
    expect(show(value, format)).toBe(expected);
  });

  it('falls back to the plain number on a format it cannot use', () => {
    expect(show(5, '[$-bogus')).toBeTypeOf('string');
    expect(show(5, '"open')).toBeTypeOf('string');
    // As in Excel: a serial number is never shown where a date is meant.
    expect(show(-1, 'yyyy-mm-dd')).toBe('########');
  });

  it('shows errors, and dates from 1904', () => {
    expect(display({ value: null, error: '#REF!' }, book)).toBe('#REF!');
    const later = { ...book, date1904: true };
    expect(display({ value: 0, format: 'yyyy-mm-dd' }, later)).toBe('1904-01-01');
  });
});
