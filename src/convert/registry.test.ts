import { describe, expect, it } from 'vitest';
import { convert, formatOf, targetsFor } from './registry';
import source from './registry.ts?raw';

describe('registry', () => {
  it('lists the targets of a note in menu order', () => {
    expect(targetsFor('md')).toEqual(['pdf', 'docx', 'md', 'txt', 'html']);
  });

  it('turns imported files into notes', () => {
    for (const from of ['txt', 'html', 'docx']) expect(targetsFor(from)).toContain('md');
  });

  it('knows other spellings of a format', () => {
    expect(formatOf('Report.MARKDOWN')).toBe('md');
    expect(formatOf('page.HTM')).toBe('html');
  });

  it('names the result after the input', async () => {
    const file = await convert(new File(['# Hi'], 'My v1.2 note.markdown'), 'txt');
    expect(file.name).toBe('My v1.2 note.txt');
    expect(file.type).toBe('text/plain');
    expect(await file.text()).toBe('Hi\n');
  });

  it('keeps the bytes of a note exported as Markdown', async () => {
    const file = await convert(new File(['**x**\r\n'], 'a.md'), 'md');
    expect([file.name, file.type, await file.text()]).toEqual([
      'a.md',
      'text/markdown',
      '**x**\r\n',
    ]);
  });

  it('rejects a pair it cannot convert', async () => {
    await expect(convert(new File([''], 'a.png'), 'md')).rejects.toThrow(
      'Conversion not supported',
    );
    await expect(convert(new File([''], 'noextension'), 'pdf')).rejects.toThrow(
      'Conversion not supported',
    );
  });
});

it('loads no converter or library before it is asked for', () => {
  const statics = [...source.matchAll(/^(?:import|export)\s[^;]*?from\s+'([^']+)'/gm)];
  expect(statics.map((match) => match[1])).toEqual(['../db/kinds']);
  expect(source.match(/^import\s+'[^']+'/m)).toBeNull();
});
