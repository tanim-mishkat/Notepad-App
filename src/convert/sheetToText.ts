import { display, extent, getCell, read, SheetError } from '../editors/sheet/engine';
import type { Convert } from './registry';
import { MIME } from './shared';

/** Past this a Markdown table is no use as a note. */
const MAX_ROWS = 2000;
const MAX_COLS = 50;

/** So that a cell reads as its text and never as Markdown. */
const escapeMarkdown = (text: string) =>
  text.replace(/[\\`*_[\]<>~|#&]/g, '\\$&').replace(/\r\n?|\n/g, '<br>');

/** The first visible sheet, as rows of the texts it shows. */
async function firstSheet(input: Blob, name: string, check?: (rows: number, cols: number) => void) {
  const book = await read(input, name);
  const sheet = book.sheets.find((each) => !each.hidden) ?? book.sheets[0]!;
  const { rows, cols } = extent(sheet);
  check?.(rows, cols);
  return {
    rows,
    cols,
    line: (row: number) => (col: number) => display(getCell(sheet, row, col), book),
  };
}

export const sheetToMd =
  (from: string): Convert =>
  async (input, name) => {
    const { rows, cols, line } = await firstSheet(input, `${name}.${from}`, (rows, cols) => {
      if (rows <= MAX_ROWS && cols <= MAX_COLS) return;
      throw new SheetError(
        'too-large',
        `Too large for a Markdown table: at most ${MAX_ROWS} rows and ${MAX_COLS} columns`,
      );
    });
    const table = Array.from({ length: rows }, (_, row) => {
      const cells = Array.from({ length: cols }, (_, col) => escapeMarkdown(line(row)(col)));
      return `| ${cells.join(' | ')} |`;
    });
    // The first row is the header, which a Markdown table cannot do without.
    if (rows) table.splice(1, 0, `|${' --- |'.repeat(cols)}`);
    return new Blob([table.length ? `${table.join('\n')}\n` : ''], { type: MIME.md });
  };

/** A line per row, its cells between tabs. */
export const sheetToTxt =
  (from: string): Convert =>
  async (input, name) => {
    const { rows, cols, line } = await firstSheet(input, `${name}.${from}`, (rows, cols) => {
      if (rows * cols > 2_000_000) {
        throw new SheetError('too-large', 'This sheet is too large for a text file');
      }
    });
    let text = '';
    for (let row = 0; row < rows; row++) {
      const cells = Array.from({ length: cols }, (_, col) =>
        line(row)(col).replace(/[\t\r\n]+/g, ' '),
      );
      text += `${cells.join('\t').replace(/\t+$/, '')}\n`;
    }
    return new Blob([text], { type: MIME.txt });
  };
