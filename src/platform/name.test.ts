import { describe, expect, it } from 'vitest';
import { safeFileName } from './name';

describe('safeFileName', () => {
  it('strips separators and illegal characters', () => {
    expect(safeFileName('a/b\\c:d*e?f"g<h>i|j\n.pdf')).toBe('abcdefghij.pdf');
    expect(safeFileName('../../secret.txt')).toBe('secret.txt');
  });

  it('keeps ordinary and non-Latin names', () => {
    expect(safeFileName('Report 2 (final).pdf')).toBe('Report 2 (final).pdf');
    expect(safeFileName('নোট.md')).toBe('নোট.md');
  });

  it('falls back when nothing is left', () => {
    expect(safeFileName(' ../ ')).toBe('file');
  });

  it('shortens long names but keeps the extension', () => {
    expect(safeFileName(`${'x'.repeat(200)}.docx`)).toBe(`${'x'.repeat(60)}.docx`);
  });
});
