import { display, extent, getCell, read, SheetError } from '../editors/sheet/engine';
import type { Convert } from './registry';
import { MIME } from './shared';

/** Past these a table is no use as a note, and the note editor is slow to open it. */
const MAX_MD_CELLS = 10_000;
const MAX_MD_COLS = 50;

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
      if (rows * cols <= MAX_MD_CELLS && cols <= MAX_MD_COLS) return;
      const cells = MAX_MD_CELLS.toLocaleString('en');
      throw new SheetError(
        'too-large',
        `Too large for a Markdown table: at most ${cells} cells and ${MAX_MD_COLS} columns`,
      );
    });
    if (!rows) return new Blob([], { type: MIME.md });
    // Written by the note editor's own writer, which escapes only what would read otherwise.
    const { serializeMarkdown } = await import('../editors/note/markdown');
    const cell = (type: string, text: string) => ({
      type,
      content: [{ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }],
    });
    // The first row is the header, which a Markdown table cannot do without.
    const table = Array.from({ length: rows }, (_, row) => {
      const text = line(row);
      const type = row ? 'tableCell' : 'tableHeader';
      return {
        type: 'tableRow',
        content: Array.from({ length: cols }, (_, col) => cell(type, text(col))),
      };
    });
    const markdown = serializeMarkdown({
      type: 'doc',
      content: [{ type: 'table', content: table }],
    });
    return new Blob([`${markdown}\n`], { type: MIME.md });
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
