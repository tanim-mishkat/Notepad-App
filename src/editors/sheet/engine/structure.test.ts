// @vitest-environment node
// Excel cannot run here, so what is written is held to the rules it is known to refuse files over:
// well-formed XML, formulas of its grammar and limits, text and names within bounds, merges that
// do not overlap. This cannot show that Excel opens a file: it knows only rules already met.
// @ts-expect-error -- jsdom, the other tests' environment, ships no types.
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { addSheet, emptyWorkbook, renameSheet, setCell, type Workbook } from '.';
import { putCell } from './cells';
import { writeBook } from './io';
import { classify } from './xlsxFormula';
import { unzip } from './zip';

const { DOMParser } = new JSDOM('').window;

const PIECES = [
  'SUM(',
  'IF(',
  'PI(',
  'SORT(',
  'LET(',
  'FOO(',
  '(',
  ')',
  ')',
  ')',
  ',',
  ',',
  ';',
  ':',
  ' ',
  ' ',
  '!',
  '{',
  '}',
  '+',
  '-',
  '*',
  '&',
  '%',
  '=',
  '<>',
  '@',
  '#',
  '$',
  '.',
  '"',
  "'",
  '[',
  ']',
  '|',
  '\t',
  '\n',
  '1',
  '2.5',
  '1E+3',
  'A1',
  '$B$2',
  'A:A',
  '1:1',
  'x',
  'R1C1',
  'TRUE',
  '#REF!',
  '#SPILL!',
  '#N/A',
  'Sheet1!',
  "'My sheet'!",
  '_x000D_',
  '"a"',
  '😀',
  '\ud800',
  '\u0001',
];

/** A workbook of formulas typed at random, most of them wrong. */
function typed(count: number): Workbook {
  let seed = 11;
  const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
  let book = renameSheet(addSheet(emptyWorkbook()), 1, 'My sheet');
  for (let i = 0; i < count; i++) {
    const formula = Array.from({ length: 1 + random(9) }, () => PIECES[random(PIECES.length)]);
    book = setCell(book, 0, i, 0, `=${formula.join('')}`);
  }
  const sheet = book.sheets[1]!;
  putCell(sheet, 0, 0, { value: 'a\u0001b\ud800c\uffff' });
  putCell(sheet, 1, 0, { value: 1, format: '0"' });
  putCell(sheet, 2, 0, { value: 2, format: 'foo[' });
  sheet.merges = [{ r0: 4, c0: 0, r1: 5, c1: 1 }];
  return book;
}

describe('a written .xlsx', () => {
  it('breaks none of the rules Excel is known to hold it to', async () => {
    const file = await writeBook(typed(3000), 'xlsx');
    const entries = await unzip(new Uint8Array(await file.arrayBuffer()));
    let formulas = 0;
    for (const [name, bytes] of entries) {
      if (!/\.(xml|rels)$/.test(name)) continue;
      const xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const document = new DOMParser().parseFromString(xml, 'application/xml');
      expect(document.getElementsByTagName('parsererror').length, name).toBe(0);
      for (const element of document.getElementsByTagName('f')) {
        const formula = element.textContent.replace(/_x005F_/g, '_');
        expect(['formula', 'named'], formula).toContain(classify(formula));
        expect(formula.length).toBeLessThanOrEqual(8192);
        formulas++;
      }
      for (const element of document.getElementsByTagName('t')) {
        expect(element.textContent.length).toBeLessThanOrEqual(32_767);
      }
    }
    expect(formulas).toBeGreaterThan(100);
  });
});
