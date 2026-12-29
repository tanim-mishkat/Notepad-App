// The note editor's check needs a DOM, which the other spreadsheet tests run without.
import { describe, expect, it, vi } from 'vitest';
import { isLossless } from '../editors/note/markdown';
import { emptyWorkbook, pasteCells, type Workbook } from '../editors/sheet/engine';
import { sheetToMd } from './sheetToText';

const source = vi.hoisted(() => ({ book: undefined as Workbook | undefined }));
vi.mock('../editors/sheet/engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../editors/sheet/engine')>()),
  read: async () => source.book,
}));

const markdownOf = async (rows: string[][]) => {
  source.book = pasteCells(emptyWorkbook(), 0, { row: 0, col: 0 }, rows);
  return (await sheetToMd('csv')(new Blob([]), 'n')).text();
};

describe('sheet to note', () => {
  it('writes a table that the rich editor keeps as it is', async () => {
    const cells = ['A & B', 'a_b', '[1]', '#1', 'a < b', '*x*', "'- w", 'p | q', ''];
    const markdown = await markdownOf([cells, cells]);
    expect(markdown.replace(/ +/g, ' ')).toContain('| A & B | a_b | [1] | #1 | a < b |');
    expect(isLossless(markdown)).toBe(true);
  });

  it('writes nothing for an empty sheet', async () => {
    expect(await markdownOf([])).toBe('');
  });
});
