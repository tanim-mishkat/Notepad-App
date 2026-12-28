// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { createPdfBlob } from './pdfEngine';

it('fetches nothing for a PDF', async () => {
  const fetched = vi.fn(async () => {
    throw new Error('fetched');
  });
  vi.stubGlobal('fetch', fetched);
  const picture = 'https://example.invalid/a.png';
  await expect(
    createPdfBlob({ content: [{ image: 'x' }], images: { x: picture } }),
  ).rejects.toThrow();
  expect(fetched).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});
