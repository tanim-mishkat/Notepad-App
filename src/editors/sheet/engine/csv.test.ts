// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { emptyWorkbook, getCell, pasteCells, setCell, type Workbook } from '.';
import { extent } from './cells';
import { readBook, writeBook } from './io';

const read = async (content: string | Uint8Array, name = 'a.csv') => {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  return readBook(bytes.slice().buffer, name);
};

const rows = (book: Workbook) => {
  const sheet = book.sheets[0]!;
  const size = extent(sheet);
  return Array.from({ length: size.rows }, (_, r) =>
    Array.from({ length: size.cols }, (_, c) => getCell(sheet, r, c)?.value ?? ''),
  );
};

const csv = async (book: Workbook, format: 'csv' | 'tsv' = 'csv') =>
  new TextDecoder('utf-8', { ignoreBOM: true }).decode(
    await (await writeBook(book, format)).arrayBuffer(),
  );

describe('reading delimited text', () => {
  it.each([
    ['commas', 'a,b\n1,2\n'],
    ['semicolons', 'a;b\n1;2\n'],
    ['tabs', 'a\tb\n1\t2\n'],
    ['pipes', 'a|b\n1|2\n'],
    ['CRLF', 'a,b\r\n1,2\r\n'],
    ['CR', 'a,b\r1,2\r'],
    ['no final newline', 'a,b\n1,2'],
    ['a BOM', '\ufeffa,b\n1,2'],
  ])('takes %s', async (_, text) => {
    expect(rows(await read(text))).toEqual([
      ['a', 'b'],
      [1, 2],
    ]);
  });

  it('takes quoted fields with delimiters, newlines and doubled quotes', async () => {
    const book = await read('"a,b","line\none","say ""hi"""\n"",x,"  y  "\n');
    expect(rows(book)).toEqual([
      ['a,b', 'line\none', 'say "hi"'],
      ['', 'x', '  y  '],
    ]);
  });

  it('keeps a quote that only starts a field as text', async () => {
    expect(rows(await read('12" pipe,"a" b\n1,2\n'))[0]).toEqual(['12" pipe', '"a" b']);
  });

  it('prefers the delimiter that splits every line alike', async () => {
    expect(rows(await read('name;price\n"a";1,50\n"b";2,25\n'))[1]).toEqual(['a', '1,50']);
    expect(rows(await read('one column\nand; a semicolon\nmore\n'))).toEqual([
      ['one column'],
      ['and; a semicolon'],
      ['more'],
    ]);
  });

  it('decodes UTF-16 and legacy encodings', async () => {
    const utf16 = new Uint8Array([0xff, 0xfe, ...[...'é,ü'].flatMap((c) => [c.charCodeAt(0), 0])]);
    expect(rows(await read(utf16))).toEqual([['é', 'ü']]);
    expect(rows(await read(new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x2c, 0x31])))).toEqual([
      ['café', 1],
    ]);
  });

  it('reads an empty file as an empty sheet', async () => {
    expect((await read('')).sheets[0]!.rows).toBe(0);
  });

  it('takes a .tsv as tab separated, whatever it holds', async () => {
    expect(rows(await read('a,b,c\td\n', 'x.tsv'))).toEqual([['a,b,c', 'd']]);
  });
});

describe('text that must survive', () => {
  const texts = [
    '00123',
    '007.50',
    '1234567890123456',
    '12345678901234567890',
    '1E5',
    '1e-3',
    '=1+1',
    '=HYPERLINK("http://example.com")',
    '+44 20 7946 0000',
    '-abc',
    '@user',
    "'quoted",
    '12/29/2026',
    '50%',
    '$5',
    'TRUE',
    '1,000',
    ' padded ',
    '.5',
    '5.',
    '-0',
    'NaN',
    'Infinity',
    '0x1F',
  ];

  it('goes from CSV to CSV unchanged, and stays text', async () => {
    const quote = (text: string) =>
      /[",\n]|^ | $/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
    const source = texts.map((text) => `${quote(text)},end`).join('\r\n');
    const book = await read(source);
    expect(rows(book).map((row) => row[0])).toEqual(texts);
    const out = await csv(book);
    expect(rows(await read(out))).toEqual(rows(book));
    for (let r = 0; r < texts.length; r++) {
      expect(getCell(book.sheets[0]!, r, 0)!.formula).toBeUndefined();
    }
  });

  it('keeps numbers that print back the same as numbers, and their zeros', async () => {
    const book = await read('0,12,-3.5,0.25,3.50,999999999999999\n');
    expect(rows(book)).toEqual([[0, 12, -3.5, 0.25, 3.5, 999999999999999]]);
    expect(await csv(book)).toBe('\ufeff0,12,-3.5,0.25,3.50,999999999999999\r\n');
  });
});

describe('writing delimited text', () => {
  const book = () =>
    pasteCells(emptyWorkbook(), 0, { row: 0, col: 0 }, [
      ['a,b', '"q"', 'x\ny', '50%'],
      ['=1+1', "'=1+1", "'-x", "'+x"],
      ["'@x", "'\tx", '-5', '2026-12-29'],
    ]);

  it('quotes per RFC 4180, with a BOM and CRLF, as the cells look', async () => {
    const out = await csv(book());
    expect(out).toBe(
      '\ufeff"a,b","""q""","x\ny",50%\r\n' +
        "2,'=1+1,'-x,'+x\r\n" +
        '\'@x,"\'\tx",-5,2026-12-29\r\n',
    );
  });

  it('marks text that a spreadsheet program would run, and reads it back as it was', async () => {
    const back = await read(await csv(book()));
    expect(rows(back).slice(1)).toEqual([
      [2, '=1+1', '-x', '+x'],
      // An ISO date is a date again.
      ['@x', '\tx', -5, 46385],
    ]);
  });

  it('does not mark numbers, and marks formulas that give text of that kind', async () => {
    const out = await csv(setCell(emptyWorkbook(), 0, 0, 0, '="="&"cmd"'));
    expect(out).toBe("\ufeff'=cmd\r\n");
  });

  it('goes from TSV to TSV unchanged, quoting only where it must', async () => {
    const values = [
      ['a,b; c', '"quoted"', 'say "hi"', '  padded  ', '1,000', 'x\ty', 'two\nlines'],
    ];
    const source = pasteCells(emptyWorkbook(), 0, { row: 0, col: 0 }, values);
    const out = await csv(source, 'tsv');
    expect(out).toBe(
      '\ufeffa,b; c\t"""quoted"""\tsay "hi"\t  padded  \t1,000\t"x\ty"\t"two\nlines"\r\n',
    );
    // A number with separators is typed as a number, which is shown as it was.
    expect(rows(await read(out, 'a.tsv'))[0]).toEqual(values[0]);
  });

  it('keeps one column of a TSV whole, whatever it holds', async () => {
    expect(rows(await read('a, b\nc; d\n', 'x.tsv'))).toEqual([['a, b'], ['c; d']]);
  });

  it('writes tabs for TSV', async () => {
    expect(await csv(grid(), 'tsv')).toBe('\ufeffa\t"b\tc"\r\n');
    function grid() {
      return pasteCells(emptyWorkbook(), 0, { row: 0, col: 0 }, [['a', 'b\tc']]);
    }
  });
});
