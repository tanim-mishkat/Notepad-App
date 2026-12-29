import { describe, expect, it } from 'vitest';
import { baseName, extOf, kindFromFile } from './kinds';
import type { Kind } from './types';

describe('kindFromFile', () => {
  const byKind: [Kind, string][] = [
    ['note', 'md markdown txt'],
    ['doc', 'docx doc odt rtf'],
    ['sheet', 'xlsx xlsm xlsb xls csv tsv ods'],
    ['pdf', 'pdf'],
    ['image', 'png jpg jpeg webp gif bmp svg avif heic heif tif tiff ico'],
    ['file', 'zip mp3 exe'],
  ];

  it.each(byKind)('maps %s extensions', (kind, extensions) => {
    for (const ext of extensions.split(' ')) {
      expect(kindFromFile(`a.${ext}`)).toBe(kind);
      expect(kindFromFile(`A.${ext.toUpperCase()}`)).toBe(kind);
    }
  });

  it('falls back to the mime type', () => {
    expect(kindFromFile('scan', 'application/pdf')).toBe('pdf');
    expect(kindFromFile('photo', 'image/x-unknown')).toBe('image');
    expect(kindFromFile('data', 'text/csv')).toBe('sheet');
    expect(kindFromFile('readme', 'text/plain')).toBe('note');
    expect(kindFromFile('blob', 'application/octet-stream')).toBe('file');
    expect(kindFromFile('blob', null)).toBe('file');
  });

  it('prefers the extension over the mime type', () => {
    expect(kindFromFile('table.csv', 'text/plain')).toBe('sheet');
  });
});

describe('extOf and baseName', () => {
  it.each([
    ['report.PDF', 'pdf', 'report'],
    ['a.tar.gz', 'gz', 'a.tar'],
    ['notes', '', 'notes'],
    ['.env', '', '.env'],
    ['Dr. Smith', '', 'Dr. Smith'],
    ['trailing.', '', 'trailing.'],
  ])('splits %s', (name, ext, base) => {
    expect(extOf(name)).toBe(ext);
    expect(baseName(name)).toBe(base);
  });
});
