import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SelectionBar from './SelectionBar';

afterEach(cleanup);

const merge = vi.fn();
const bar = (images: number, pdfs: number) =>
  render(
    <SelectionBar
      count={images + pdfs + 1}
      images={images}
      pdfs={pdfs}
      onConvert={() => {}}
      onMerge={merge}
      onMove={() => {}}
      onDelete={() => {}}
    />,
  );

describe('Merge in the selection bar', () => {
  it('is offered for two or more PDFs', () => {
    bar(0, 2);
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
    expect(merge).toHaveBeenCalled();
  });

  it.each([
    ['one PDF', 0, 1],
    ['no PDF', 0, 0],
    // Images have their own way to a PDF, through Convert.
    ['PDFs with images', 1, 3],
  ])('is not offered for %s', (_case, images, pdfs) => {
    bar(images, pdfs);
    expect(screen.queryByRole('button', { name: 'Merge' })).toBeNull();
  });
});
