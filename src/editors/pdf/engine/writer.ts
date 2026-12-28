// The pdf-lib side: opening a file to rewrite it, and saving.
import {
  EncryptedPDFError,
  PDFArray,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRef,
  type PDFPage,
  type PDFPageLeaf,
} from '@cantoo/pdf-lib';
import { normalizeRotation, type PageGeometry } from './geometry';
import { MAX_WRITE_BYTES, PdfError, readBytes } from './types';

const ascii = (bytes: Uint8Array) => String.fromCharCode(...bytes);

/**
 * pdf-lib reads a cut-off file without complaint and would write it back with pages gone,
 * so what it read is checked.
 */
export async function load(pdf: Blob): Promise<PDFDocument> {
  const bytes = await readBytes(pdf, MAX_WRITE_BYTES);
  if (!ascii(bytes.subarray(0, 1024)).includes('%PDF-')) throw new PdfError('unreadable');
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (error) {
    if (error instanceof EncryptedPDFError) throw new PdfError('protected');
    throw error;
  }
  // The end marker is the last thing written, give or take some padding.
  if (!ascii(bytes.subarray(-4096)).includes('%%EOF')) throw new PdfError('unreadable');
  const pages = doc.getPages();
  const count = doc.catalog.Pages().lookup(PDFName.of('Count'), PDFNumber).asNumber();
  if (!pages.length || pages.length !== count) throw new PdfError('unreadable');
  for (const { node } of pages) {
    const contents = node.get(PDFName.Contents);
    const resolved = doc.context.lookup(contents);
    const parts = resolved instanceof PDFArray ? resolved.asArray() : [contents];
    if (parts.some((part) => part instanceof PDFRef && !doc.context.lookup(part))) {
      throw new PdfError('unreadable');
    }
  }
  return doc;
}

export async function save(doc: PDFDocument): Promise<Blob> {
  const bytes = await doc.save({
    useObjectStreams: true,
    updateFieldAppearances: false,
    addDefaultPage: false,
  });
  return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
}

/**
 * Draws text the standard fonts cannot, as Markdown to PDF does. Loaded only then: it brings
 * a font along.
 */
export const loadDrawer = async () => {
  const { createLineDrawer } = await import('../../../convert/lineRender');
  return createLineDrawer({ transparent: true, shrink: true });
};

/** A box as pdf-lib returns it may have negative sides. */
const normalized = (box: { x: number; y: number; width: number; height: number }) => ({
  x: Math.min(box.x, box.x + box.width),
  y: Math.min(box.y, box.y + box.height),
  width: Math.abs(box.width),
  height: Math.abs(box.height),
});

/** The same page that pdf.js shows: the crop box within the media box, turned. */
export function geometry(page: PDFPage): PageGeometry {
  const media = normalized(page.getMediaBox());
  const crop = normalized(page.getCropBox());
  const x = Math.max(media.x, crop.x);
  const y = Math.max(media.y, crop.y);
  const width = Math.min(media.x + media.width, crop.x + crop.width) - x;
  const height = Math.min(media.y + media.height, crop.y + crop.height) - y;
  const unit = page.node.lookup(PDFName.of('UserUnit'));
  return {
    box: width > 0 && height > 0 ? { x, y, width, height } : media,
    rotation: normalizeRotation(page.getRotation().angle),
    unit: unit instanceof PDFNumber && unit.asNumber() > 0 ? unit.asNumber() : 1,
  };
}

/** Gives the page its own list of content streams, so that drawing on it changes no other. */
export function ownContents(node: PDFPageLeaf) {
  const contents = node.lookup(PDFName.Contents);
  if (contents instanceof PDFArray) node.set(PDFName.Contents, contents.clone());
}
