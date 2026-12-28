// @vitest-environment node
import { expect, it, vi } from 'vitest';

it('works without Intl.Segmenter', async () => {
  const { Segmenter } = Intl;
  Object.assign(Intl, { Segmenter: undefined });
  try {
    vi.resetModules();
    const { wrapText } = await import('./lineLayout');
    const count = (text: string) => [...text].length;
    expect(wrapText('one two three', 7, count)).toEqual(['one two', 'three']);
    expect(wrapText('𠀀𠀁𠀂', 2, count)).toEqual(['𠀀𠀁', '𠀂']);
    const { default: mdToPdf } = await import('./mdToPdf');
    const pdf = await mdToPdf(new Blob([`Plain Latin ${'x'.repeat(600)}`]), 'n');
    expect(pdf.size).toBeGreaterThan(1000);
  } finally {
    Object.assign(Intl, { Segmenter });
  }
});
