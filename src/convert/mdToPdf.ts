import { createLineDrawer } from './lineRender';
import { parseBlocks } from './model';
import { buildContent } from './pdfContent';
import { createPdfBlob } from './pdfEngine';
import { readText } from './shared';
import type { Convert } from './registry';

/** A4 is 595.28 points wide. */
const MARGIN = 56;
const CONTENT_WIDTH = 595.28 - 2 * MARGIN;

const mdToPdf: Convert = async (input, name) => {
  // Composed accents are in the font more often than combining ones.
  const blocks = parseBlocks((await readText(input)).normalize('NFC'));
  const place = { width: CONTENT_WIDTH, spacing: 6 };

  return createPdfBlob({
    info: { title: name },
    pageSize: 'A4',
    pageMargins: MARGIN,
    defaultStyle: { fontSize: 11, lineHeight: 1.2 },
    content: await buildContent(blocks, place, createLineDrawer),
  });
};

export default mdToPdf;
