// @vitest-environment node
// Answers the real Excel gave (build 16.0.20625), so that they can be checked without it.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { emptyWorkbook, getCell, pasteCells, recalc, type Cell } from '.';
import { newSheet, putCell } from './cells';
import { display } from './format';
import { colIndex } from './refs';

/** Excel's answer: its type and value, and why ours may differ (an index into `reasons`). */
type Case = [formula: string, type: 'n' | 's' | 'b' | 'e' | 'z', value: unknown, reason?: number];

interface Oracle {
  reasons: string[];
  /** Each a sheet of inputs named `S`, and formulas that read it. */
  suites: { inputs: [at: string, cell: Cell][]; cases: Case[] }[];
  /** `texts[i][j]` is what Excel shows for `values[j]` in the format `codes[i]`. */
  formats: { codes: string[]; values: Cell['value'][]; texts: string[][] };
}

const oracle = JSON.parse(
  readFileSync(new URL('./oracle.json', import.meta.url), 'utf8'),
) as Oracle;

function answers({ inputs, cases }: Oracle['suites'][number]) {
  const data = newSheet('S');
  for (const [name, cell] of inputs) {
    const [, col, row] = /^([A-Z]+)(\d+)$/.exec(name)!;
    putCell(data, Number(row) - 1, colIndex(col!), cell);
  }
  const loaded = recalc({ sheets: [data, newSheet('F')] });
  const book = pasteCells(
    loaded,
    1,
    { row: 0, col: 1 },
    cases.map(([formula]) => [`=${formula}`]),
  );
  return cases.map((_, row) => getCell(book.sheets[1]!, row, 1));
}

function agrees([, type, value]: Case, cell: Cell | undefined): boolean {
  if (type === 'e') return cell?.error === value;
  if (cell?.error) return false;
  const ours = cell?.value ?? null;
  if (type === 'z') return ours === null;
  if (type !== 'n') return ours === value;
  const excel = value as number;
  return (
    typeof ours === 'number' &&
    Math.abs(ours - excel) <= 4e-15 * Math.max(Math.abs(ours), Math.abs(excel))
  );
}

describe('formulas, against Excel', () => {
  it('differs only where a reason is listed', () => {
    const unexplained: string[] = [];
    const settled: string[] = [];
    const counts: Record<string, number> = {};
    for (const suite of oracle.suites) {
      const ours = answers(suite);
      suite.cases.forEach((each, i) => {
        const [formula, type, value, reason] = each;
        if (agrees(each, ours[i])) {
          if (reason !== undefined) settled.push(formula);
          return;
        }
        if (reason === undefined) {
          const got = ours[i]?.error ?? String(ours[i]?.value);
          unexplained.push(`=${formula}: Excel ${type} ${String(value)}, ours ${got}`);
        } else counts[oracle.reasons[reason]!] = (counts[oracle.reasons[reason]!] ?? 0) + 1;
      });
    }
    expect(unexplained).toEqual([]);
    // One that now agrees is taken off the list, so that it cannot regress unseen.
    expect(settled).toEqual([]);
    expect(counts).toMatchInlineSnapshot(`
      {
        "SUMPRODUCT of one blank cell": 1,
        "TEXT of a negative or unbounded elapsed time: Excel counts, ours is an error": 7,
        "TEXT with a colour: the Excel asked refuses it, ours shows the number": 120,
        "TEXT with a format Excel refuses, ours shows something": 65,
        "a date held as text in the range is only a date in one locale": 6,
        "a function, union, intersection or array constant that is not implemented": 10,
        "a reference passed on by + or IF is read as its value": 2,
        "arrays and implicit intersection are not implemented": 12,
        "text that reads differently by locale: not guessed, the file keeps its value": 202,
        "the last digits of a power": 10,
      }
    `);
  });
});

/** Where showing a cell and `TEXT` part ways, or the answer depends on the column or locale. */
function excused(code: string, shown: string, text: string): string | undefined {
  if (/^#+$/.test(text) || /^#+$/.test(shown)) return 'a date or time out of range shows ####';
  if (code.includes('*')) return 'a `*` fill is as wide as the column';
  if (/\[\$-40[7C]\]/.test(code)) return 'month and day names of another language';
  if (/General|^@|"@| @|@"/.test(code) && /E-\d/.test(shown)) {
    return 'General is narrowed as the grid does';
  }
}

describe('displayed text, against Excel', () => {
  it('differs only in the known ways', () => {
    const { codes, values, texts } = oracle.formats;
    const unexplained: string[] = [];
    const counts: Record<string, number> = {};
    const book = emptyWorkbook();
    const plain = (text: string) => text.replaceAll('\u00a0', ' ').trim();
    codes.forEach((format, i) => {
      values.forEach((value, j) => {
        const shown = display({ value, format }, book);
        const text = texts[i]![j]!;
        if (plain(shown) === plain(text)) return;
        const reason = excused(format, shown, text);
        if (reason) counts[reason] = (counts[reason] ?? 0) + 1;
        else unexplained.push(`${format} | ${String(value)}: Excel «${text}», ours «${shown}»`);
      });
    });
    expect(unexplained).toEqual([]);
    expect(counts).toMatchInlineSnapshot(`
      {
        "General is narrowed as the grid does": 6,
        "a \`*\` fill is as wide as the column": 180,
        "a date or time out of range shows ####": 449,
        "month and day names of another language": 45,
      }
    `);
  });
});
