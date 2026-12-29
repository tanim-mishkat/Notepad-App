// Files Microsoft Word itself wrote (16.0), where the others here are made by this app's own
// libraries: styles by theme, numbering, sections, fields, and Word's own encryption.
import { Blob as NodeBlob } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import docxToMd from '../../convert/docxToMd';
import { isLossless } from '../note/markdown';
import { drawDoc, readDoc } from './render';

beforeAll(() => {
  vi.stubGlobal('Blob', NodeBlob);
  URL.createObjectURL ??= () => 'blob:word';
  URL.revokeObjectURL ??= () => {};
});

const file = (name: string) =>
  new Blob([readFileSync(`${import.meta.dirname}/fixtures/${name}`)]) as unknown as Blob;
const draw = async (name: string) =>
  drawDoc(await readDoc(file(name)), document.implementation.createHTMLDocument(''));

describe('a report written in Word', () => {
  it('is drawn sheet by sheet with all its text', async () => {
    const { sheets, links } = await draw('word-report.docx');
    expect(sheets.map((sheet) => [sheet.style.width, sheet.style.minHeight])).toEqual([
      ['612pt', '792pt'],
      ['612pt', '792pt'],
      // The last section lies on its side.
      ['792pt', '612pt'],
    ]);
    const [first, second, third] = sheets.map((sheet) => sheet.textContent);
    for (const text of [
      'Quarterly review',
      'Revenue rose by 12% while costs fell, for the first time. See the full figures.',
      'Next steps',
      'Hire two engineers',
      'Matters arising',
      'Audited in March.',
    ]) {
      expect(first).toContain(text);
    }
    expect(sheets[0]!.querySelector('header')!.textContent).toBe('Acme Ltd: Confidential');
    expect(sheets[0]!.querySelectorAll('td')).toHaveLength(9);
    expect(sheets[0]!.querySelectorAll('li, p[class*="-num-"]').length).toBeGreaterThan(5);
    expect(second).toContain('This paragraph begins the second page.');
    expect(third).toBe('This section lies on its side.');
    expect(links.get(sheets[0]!.querySelector('a[role=link]')!)).toEqual({
      type: 'url',
      href: 'https://example.com/figures?year=2025',
    });
  });

  it('opens as a note in the rich view', async () => {
    const markdown = await (await docxToMd(file('word-report.docx'), 'x')).text();
    expect(markdown).toContain('# Summary');
    expect(markdown).toContain('| Q2      | 1,310   | +9%    |');
    expect(markdown).toContain('[the full figures](https://example.com/figures?year=2025)');
    expect(isLossless(markdown)).toBe(true);
  });
});

describe('other scripts, a picture and a text box from Word', () => {
  it('are drawn', async () => {
    const { sheets, pictures } = await draw('word-scripts.docx');
    const text = sheets[0]!.textContent;
    for (const piece of ['年度報告。', 'কমিটি আগামী বছরের', 'تقرير سنوي', 'In a text box']) {
      expect(text).toContain(piece);
    }
    expect(pictures).toHaveLength(1);
  });

  it('opens as a note in the rich view', async () => {
    const markdown = await (await docxToMd(file('word-scripts.docx'), 'x')).text();
    expect(isLossless(markdown)).toBe(true);
  });
});

describe('what Word writes that is not shown', () => {
  it.each([
    ['word-locked.docx', 'protected'],
    ['word-old.doc', 'format'],
    ['word-open.odt', 'format'],
  ])('%s is told apart: %s', async (name, code) => {
    await expect(readDoc(file(name))).rejects.toMatchObject({ name: 'DocError', code });
  });
});
