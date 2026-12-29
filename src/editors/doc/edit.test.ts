import { describe, expect, it } from 'vitest';
import docxToMd from '../../convert/docxToMd';
import { isLossless } from '../note/markdown';
import { docx, p } from './docx.fixture';
import { REALISTIC, realisticBlob } from './realistic.fixture';

describe('a Word file as a note', () => {
  it.each(Object.keys(REALISTIC))('opens %s in the rich view', async (name) => {
    const markdown = await (await docxToMd(await realisticBlob(name), name)).text();
    expect(isLossless(markdown)).toBe(true);
  });

  // The note editor keeps anything that reads as a footnote mark in its source view.
  it('opens literal footnote marks in the source view', async () => {
    const markdown = await (
      await docxToMd(await docx({ body: p('See [^1] for more.') }), 'x')
    ).text();
    expect(markdown.trim()).toBe('See \\[^1\\] for more.');
    expect(isLossless(markdown)).toBe(false);
  });
});
