import { needsRenderedPages } from './fontCoverage';
import { createLineDrawer, type Draw } from './lineRender';
import { parseBlocks } from './model';
import { headingNeedsBreak, pdfContent } from './pdfContent';
import { createPdfBlob } from './pdfEngine';
import { readText } from './shared';
import type { Convert } from './registry';

/** A4 is 595.28 points wide. */
const MARGIN = 56;
const CONTENT_WIDTH = 595.28 - 2 * MARGIN;

const mdToPdf: Convert = async (input, name) => {
  // Composed accents are in the font more often than combining ones; it has no tab.
  const source = (await readText(input)).normalize('NFC').replaceAll('\t', '    ');
  const blocks = parseBlocks(source);
  const text = JSON.stringify(blocks, (key, value) => (key === 'href' ? undefined : value));
  // The canvas is only set up for a note that has something the font cannot draw.
  const draw: Draw = needsRenderedPages(text) ? await createLineDrawer() : () => [];

  return createPdfBlob({
    info: { title: name },
    pageSize: 'A4',
    pageMargins: MARGIN,
    defaultStyle: { fontSize: 11, lineHeight: 1.2 },
    content: pdfContent(blocks, { width: CONTENT_WIDTH, spacing: 6 }, draw),
    pageBreakBefore: headingNeedsBreak,
  });
};

export default mdToPdf;
