// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  emptyWorkbook,
  addSheet,
  getCell,
  pasteCells,
  recalc,
  renameSheet,
  setCell,
  type Workbook,
} from '.';

/**
 * ```
 *      A        B       C       D    E
 * 1    1        2       3       10   a
 * 2    apple    TRUE    '12     20   b
 * 3    (empty)  =1/0    -4.5    30   c
 * ```
 * and `'Other sheet'!A1` holding 100.
 */
function fixture(): Workbook {
  let book = pasteCells(emptyWorkbook(), 0, { row: 0, col: 0 }, [
    ['1', '2', '3', '10', 'a'],
    ['apple', 'TRUE', "'12", '20', 'b'],
    ['', '=1/0', '-4.5', '30', 'c'],
  ]);
  book = addSheet(book, 'Other sheet');
  return setCell(book, 1, 0, 0, '100');
}

const base = fixture();

/** What the formula gives in a cell far from the data: its value, or its error. */
function evaluate(formula: string) {
  const book = setCell(base, 0, 20, 8, `=${formula}`);
  const cell = getCell(book.sheets[0]!, 20, 8)!;
  return cell.error ?? cell.value;
}

const table = (cases: [string, unknown][]) =>
  it.each(cases)('%s', (formula, expected) => {
    const result = evaluate(formula);
    if (typeof expected === 'number') expect(result).toBeCloseTo(expected, 9);
    else expect(result).toBe(expected);
  });

describe('operators', () => {
  table([
    ['1+2*3', 7],
    ['(1+2)*3', 9],
    ['10-4-3', 3],
    ['100/10/2', 5],
    ['2^3^2', 64],
    ['-2^2', 4],
    ['2^-1', 0.5],
    ['--3', 3],
    ['+A1', 1],
    ['50%', 0.5],
    ['200*10%', 20],
    ['-50%', -0.5],
    ['1&2', '12'],
    ['"a"&"b"&"c"', 'abc'],
    ['"say ""hi"""', 'say "hi"'],
    ['"x"&TRUE', 'xTRUE'],
    ['0.1+0.2-0.3', 0],
    ['0.1+0.2=0.3', true],
    ['1=1', true],
    ['1<>1', false],
    ['1<2', true],
    ['2<=2', true],
    ['3>2', true],
    ['2>=3', false],
    ['"abc"="ABC"', true],
    ['"a"<"b"', true],
    ['999<"1"', true],
    ['"z"<FALSE', true],
    ['FALSE<TRUE', true],
    ['A3=0', true],
    ['A3=""', true],
    ['1+2=3&""', false],
    ['1&2=12', false],
  ]);
});

describe('coercion', () => {
  table([
    ['A3+1', 1],
    ['A3&"x"', 'x'],
    ['A3', 0],
    ['C2+1', 13],
    ['"3"*"4"', 12],
    ['"50%"*2', 1],
    ['TRUE+1', 2],
    ['B2*5', 5],
    ['A2+1', '#VALUE!'],
    ['""+1', '#VALUE!'],
    ['C2=12', false],
    ['SUM(C2,1)', 1],
    ['SUM(C2:C2,1)', 1],
    ['SUM("5",TRUE)', 6],
    ['SUM(A2:B2)', 0],
    ['SUM("x")', '#VALUE!'],
  ]);
});

describe('errors', () => {
  table([
    ['1/0', '#DIV/0!'],
    ['B3', '#DIV/0!'],
    ['B3+1', '#DIV/0!'],
    ['SUM(A1:C3)', '#DIV/0!'],
    ['-B3', '#DIV/0!'],
    ['B3&"a"', '#DIV/0!'],
    ['#N/A', '#N/A'],
    ['1+#REF!', '#REF!'],
    ['Missing!A1', '#REF!'],
    ['SQRT(-1)', '#NUM!'],
    ['10^400', '#NUM!'],
    ['0^0', '#NUM!'],
    ['(-8)^(1/3)', '#NUM!'],
    ['NOPE(1)', '#NAME?'],
    ['total*2', '#NAME?'],
    ['A1:B2+1', '#VALUE!'],
    ['1+', '#ERROR!'],
    ['SUM(', '#ERROR!'],
    ['ABS()', '#ERROR!'],
    ['ABS(1,2)', '#ERROR!'],
    ['"open', '#ERROR!'],
    ['{1,2}', '#NAME?'],
    ['[Book2.xlsx]Sheet1!A1', '#NAME?'],
    ['Table1[Column]', '#NAME?'],
    ['WEBSERVICE("http://example.com")', '#NAME?'],
    ['HYPERLINK("http://example.com")', '#NAME?'],
    ["cmd|' /C calc'!A0", '#NAME?'],
  ]);
});

describe('references', () => {
  table([
    ['$A$1+A$1+$A1', 3],
    ['a1+b1', 3],
    ['SUM(A1:D1)', 16],
    ['SUM(D1:A1)', 16],
    ['SUM(D:D)', 60],
    ['SUM(1:1)', 16],
    ['SUM(C:D)', 58.5],
    ["'Other sheet'!A1", 100],
    ["SUM('Other sheet'!A1:B2)", 100],
    ["'OTHER SHEET'!A1*2", 200],
    ['SUM(A1:A1,D1:D2)', 31],
  ]);
});

describe('maths', () => {
  table([
    ['SUM()', '#ERROR!'],
    ['SUM(1,2,3)', 6],
    ['AVERAGE(D1:D3)', 20],
    ['AVERAGE(A2:A3)', '#DIV/0!'],
    ['MIN(D1:D3,5)', 5],
    ['MAX(D1:D3)', 30],
    ['MIN(A2:A3)', 0],
    ['PRODUCT(D1:D3)', 6000],
    ['COUNT(A1:E3)', 7],
    ['COUNT("1",TRUE,"a")', 2],
    ['COUNTA(A1:E3)', 14],
    ['COUNTBLANK(A1:E3)', 1],
    ['ABS(C3)', 4.5],
    ['INT(C3)', -5],
    ['INT(4.9)', 4],
    ['SQRT(16)', 4],
    ['POWER(2,10)', 1024],
    ['MOD(7,3)', 1],
    ['MOD(-7,3)', 2],
    ['MOD(7,-3)', -2],
    ['MOD(1,0)', '#DIV/0!'],
    ['ROUND(2.5,0)', 3],
    ['ROUND(-2.5,0)', -3],
    ['ROUND(1.005,2)', 1.01],
    ['ROUND(1234,-2)', 1200],
    ['ROUNDUP(1.231,2)', 1.24],
    ['ROUNDUP(-1.231,2)', -1.24],
    ['ROUNDDOWN(1.239,2)', 1.23],
    ['ROUNDDOWN(-1.239,2)', -1.23],
    ['ROUNDUP(0.1+0.2,1)', 0.3],
  ]);
});

describe('logic', () => {
  table([
    ['IF(A1=1,"yes","no")', 'yes'],
    ['IF(A1=2,"yes","no")', 'no'],
    ['IF(FALSE,1)', false],
    ['IF(TRUE,,2)', 0],
    ['IF(1,1,1/0)', 1],
    ['IF(B3,1,2)', '#DIV/0!'],
    ['IF("x",1,2)', '#VALUE!'],
    ['IFERROR(1/0,"oops")', 'oops'],
    ['IFERROR(5,"oops")', 5],
    ['IFNA(MATCH("z",E1:E3,0),"none")', 'none'],
    ['IFNA(1/0,2)', '#DIV/0!'],
    ['AND(TRUE,1)', true],
    ['AND(TRUE,0)', false],
    ['OR(FALSE,0)', false],
    ['OR(FALSE,1)', true],
    ['AND(A3:A3)', '#VALUE!'],
    ['NOT(0)', true],
    ['ISBLANK(A3)', true],
    ['ISBLANK(A1)', false],
    ['ISNUMBER(C2)', false],
    ['ISNUMBER(C1)', true],
    ['ISTEXT(C2)', true],
    ['ISERROR(B3)', true],
    ['ISERROR(A1)', false],
  ]);
});

describe('conditional sums', () => {
  table([
    ['SUMIF(D1:D3,">15")', 50],
    ['SUMIF(E1:E3,"b",D1:D3)', 20],
    ['SUMIF(E1:E3,"<>b",D1:D3)', 40],
    ['SUMIF(E1:E3,"B",D1)', 20],
    ['COUNTIF(D1:D3,20)', 1],
    ['COUNTIF(D1:D3,">=20")', 2],
    ['COUNTIF(E1:E3,"?")', 3],
    ['COUNTIF(A1:E3,"a*")', 2],
    ['COUNTIF(A1:E3,"")', 1],
    ['COUNTIF(A1:E3,TRUE)', 1],
    ['COUNTIF(A1:E3,12)', 1],
    ['AVERAGEIF(D1:D3,">10")', 25],
    ['AVERAGEIF(D1:D3,">99")', '#DIV/0!'],
    ['SUMPRODUCT(A1:C1,A1:C1)', 14],
    ['SUMPRODUCT(D1:D3)', 60],
    ['SUMPRODUCT(A1:B1,A1:C1)', '#VALUE!'],
  ]);
});

describe('lookup', () => {
  table([
    ['VLOOKUP(20,D1:E3,2,FALSE)', 'b'],
    ['VLOOKUP(25,D1:E3,2)', 'b'],
    ['VLOOKUP(25,D1:E3,2,TRUE)', 'b'],
    ['VLOOKUP(25,D1:E3,2,FALSE)', '#N/A'],
    ['VLOOKUP(5,D1:E3,2)', '#N/A'],
    ['VLOOKUP(20,D1:E3,3,FALSE)', '#REF!'],
    ['VLOOKUP(20,D1:E3,0,FALSE)', '#VALUE!'],
    ['HLOOKUP(2,A1:C3,2,FALSE)', true],
    ['MATCH("B",E1:E3,0)', 2],
    ['MATCH(25,D1:D3)', 2],
    ['MATCH(25,D1:D3,1)', 2],
    ['MATCH("z",E1:E3,0)', '#N/A'],
    ['INDEX(D1:E3,2,2)', 'b'],
    ['INDEX(D1:D3,3)', 30],
    ['INDEX(A1:D1,4)', 10],
    ['INDEX(D1:E3,4,1)', '#REF!'],
    ['SUM(INDEX(D1:E3,0,1))', 60],
    ['INDEX(E1:E3,MATCH(30,D1:D3,0))', 'c'],
  ]);
});

describe('text', () => {
  table([
    ['CONCATENATE("a",1,TRUE)', 'a1TRUE'],
    ['CONCAT(E1:E3)', 'abc'],
    ['TEXTJOIN(", ",TRUE,A3,E1:E3)', 'a, b, c'],
    ['TEXTJOIN("-",FALSE,A3,E1)', '-a'],
    ['LEFT("hello",2)', 'he'],
    ['LEFT("hello")', 'h'],
    ['RIGHT("hello",3)', 'llo'],
    ['RIGHT("hello",0)', ''],
    ['MID("hello",2,3)', 'ell'],
    ['MID("hello",9,3)', ''],
    ['MID("hello",0,3)', '#VALUE!'],
    ['LEN("héllo")', 5],
    ['LEN(A3)', 0],
    ['TRIM("  a   b  ")', 'a b'],
    ['UPPER("aBc")', 'ABC'],
    ['LOWER("aBc")', 'abc'],
    ['TEXT(1234.5,"#,##0.00")', '1,234.50'],
    ['TEXT(0.25,"0%")', '25%'],
    ['TEXT(DATE(2026,12,29),"yyyy-mm-dd")', '2026-12-29'],
    ['VALUE("1,234.5")', 1234.5],
    ['VALUE("2026-12-29")', 46385],
    ['VALUE("abc")', '#VALUE!'],
  ]);
});

describe('dates', () => {
  table([
    ['DATE(2026,12,29)', 46385],
    ['DATE(2026,13,1)', 46388],
    ['DATE(2026,3,0)', 46081],
    ['DATE(1900,1,1)', 1],
    ['DATE(1900,3,1)', 61],
    ['YEAR(46385)', 2026],
    ['MONTH(46385)', 12],
    ['DAY(46385)', 29],
    ['YEAR("2026-12-29")', 2026],
    ['DAY(60)', 29],
    ['YEAR(-1)', '#NUM!'],
  ]);

  it('counts from 1904 where the workbook does', () => {
    let book: Workbook = { ...emptyWorkbook(), date1904: true };
    book = setCell(book, 0, 0, 0, '=DATE(2026,12,29)');
    expect(getCell(book.sheets[0]!, 0, 0)!.value).toBe(46385 - 1462);
    book = setCell(book, 0, 0, 1, '=YEAR(A1)');
    expect(getCell(book.sheets[0]!, 0, 1)!.value).toBe(2026);
  });
});

describe('volatile functions', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('are redone by every edit and by recalc, along with what reads them', () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 29, 12) });
    let book = setCell(emptyWorkbook(), 0, 0, 0, '=TODAY()');
    book = setCell(book, 0, 0, 1, '=A1+1');
    book = setCell(book, 0, 0, 2, '=NOW()');
    const value = (b: Workbook, col: number) => getCell(b.sheets[0]!, 0, col)!.value;
    expect([value(book, 0), value(book, 1), value(book, 2)]).toEqual([46385, 46386, 46385.5]);
    vi.setSystemTime(new Date(2026, 11, 31, 18));
    expect(value(setCell(book, 0, 5, 5, '1'), 1)).toBe(46388);
    const fresh = recalc(book);
    expect([value(fresh, 1), value(fresh, 2)]).toEqual([46388, 46387.75]);
    // The workbook it was made from is as it was.
    expect(value(book, 1)).toBe(46386);
  });
});

describe('circles', () => {
  const run = (cells: [number, number, string][], book = emptyWorkbook()) =>
    cells.reduce((next, [row, col, input]) => setCell(next, 0, row, col, input), book);
  const result = (book: Workbook, row: number, col: number, sheet = 0) => {
    const cell = getCell(book.sheets[sheet]!, row, col)!;
    return cell.error ?? cell.value;
  };

  it('gives an error for a cell that reads itself, and recovers', () => {
    let book = run([[0, 0, '=A1+1']]);
    expect(result(book, 0, 0)).toBe('#CIRC!');
    book = run([[0, 0, '5']], book);
    expect(result(book, 0, 0)).toBe(5);
  });

  it('marks a long circle and what reads it, then heals when broken', () => {
    const size = 5000;
    let book = pasteCells(
      emptyWorkbook(),
      0,
      { row: 0, col: 0 },
      Array.from({ length: size }, (_, i) => [`=A${((i + 1) % size) + 1}+1`]),
    );
    book = run([[0, 1, '=A7*2']], book);
    expect(result(book, 0, 0)).toBe('#CIRC!');
    expect(result(book, size - 1, 0)).toBe('#CIRC!');
    expect(result(book, 0, 1)).toBe('#CIRC!');
    book = run([[size - 1, 0, '0']], book);
    expect(result(book, 0, 0)).toBe(size - 1);
    expect(result(book, 0, 1)).toBe((size - 7) * 2);
  });

  it('finds circles through ranges and across sheets', () => {
    let book = run([
      [0, 0, '=SUM(B1:B5)'],
      [2, 1, '=A1'],
    ]);
    expect(result(book, 0, 0)).toBe('#CIRC!');
    expect(result(book, 2, 1)).toBe('#CIRC!');
    book = addSheet(run([[0, 0, '=Sheet2!A1']]), 'Sheet2');
    book = setCell(book, 1, 0, 0, '=Sheet1!A1');
    expect(result(book, 0, 0)).toBe('#CIRC!');
    expect(result(book, 0, 0, 1)).toBe('#CIRC!');
  });

  it('does not take a shared range for a circle', () => {
    const book = run([
      [0, 0, '1'],
      [1, 0, '=SUM($A$1:A1)'],
      [2, 0, '=SUM($A$1:A2)'],
      [3, 0, '=SUM(A:A)'],
    ]);
    expect(result(book, 2, 0)).toBe(2);
    expect(result(book, 3, 0)).toBe('#CIRC!');
  });
});

describe('long chains', () => {
  const size = 50_000;

  it('are calculated without running out of stack', () => {
    let book = pasteCells(
      emptyWorkbook(),
      0,
      { row: 0, col: 0 },
      Array.from({ length: size }, (_, i) => [i ? `=A${i}+1` : '1']),
    );
    const last = () => getCell(book.sheets[0]!, size - 1, 0)!.value;
    expect(last()).toBe(size);
    book = setCell(book, 0, 0, 0, '11');
    expect(last()).toBe(size + 10);
    expect(getCell(recalc(book).sheets[0]!, size - 1, 0)!.value).toBe(size + 10);
  }, 30_000);
});

describe('incremental recalculation', () => {
  it('keeps every version of a workbook right, as undo needs', () => {
    let book = pasteCells(emptyWorkbook(), 0, { row: 0, col: 0 }, [['1', '=A1*2', '=B1*2']]);
    const first = book;
    book = setCell(book, 0, 0, 0, '10');
    const second = setCell(first, 0, 0, 1, '=A1*3');
    const third = setCell(book, 0, 0, 0, '100');
    const values = (b: Workbook) => [0, 1, 2].map((col) => getCell(b.sheets[0]!, 0, col)!.value);
    expect(values(first)).toEqual([1, 2, 4]);
    expect(values(second)).toEqual([1, 3, 6]);
    expect(values(third)).toEqual([100, 200, 400]);
    expect(values(setCell(first, 0, 0, 0, '5'))).toEqual([5, 10, 20]);
    expect(values(setCell(second, 0, 0, 0, '5'))).toEqual([5, 15, 30]);
  });

  it('shares what an edit did not touch', () => {
    let book = addSheet(emptyWorkbook());
    book = setCell(book, 1, 0, 0, '1');
    const next = setCell(book, 0, 0, 0, '2');
    expect(next.sheets[1]).toBe(book.sheets[1]);
  });

  it('follows a sheet that changes its name', () => {
    let book = addSheet(emptyWorkbook(), 'Data');
    book = setCell(book, 0, 0, 0, '=Data!A1*2');
    book = setCell(book, 1, 0, 0, '4');
    book = renameSheet(book, 1, "Bob's data");
    expect(getCell(book.sheets[0]!, 0, 0)).toMatchObject({
      formula: "'Bob''s data'!A1*2",
      value: 8,
    });
    book = setCell(book, 1, 0, 0, '5');
    expect(getCell(book.sheets[0]!, 0, 0)!.value).toBe(10);
  });
});
