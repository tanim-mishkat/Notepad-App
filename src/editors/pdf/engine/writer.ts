// The pdf-lib side: opening a file to rewrite it, and saving.
import {
  concatTransformationMatrix,
  drawObject,
  EncryptedPDFError,
  PDFArray,
  PDFDocument,
  PDFDict,
  PDFName,
  PDFNull,
  PDFNumber,
  PDFPageLeaf,
  PDFPageTree,
  PDFStream,
  PDFRef,
  popGraphicsState,
  pushGraphicsState,
  type PDFPage,
} from '@cantoo/pdf-lib';
import { displayedSize, normalizeRotation, type Matrix, type PageGeometry } from './geometry';
import { closeRaw, isEncrypted, openRaw, viewerPages } from './pdfjs';
import { breathe } from './queue';
import { MAX_WRITE_BYTES, PdfError, readBytes, readOnlyReason, toPdfError } from './types';

const latin1 = new TextDecoder('latin1');

/** How far from the end `%%EOF` is looked for: more than any tool appends after it. */
const END_REACH = 8 * 2 ** 20;

/** Where the last `%%EOF` begins, or -1. */
export function lastEnd(bytes: Uint8Array) {
  const from = Math.max(0, bytes.length - END_REACH);
  // Byte by byte: a file of near misses must cost no more than any other.
  for (let at = bytes.length - 5; at >= from; at--) {
    if (
      bytes[at] === 0x25 &&
      bytes[at + 1] === 0x25 &&
      bytes[at + 2] === 0x45 &&
      bytes[at + 3] === 0x4f &&
      bytes[at + 4] === 0x46
    ) {
      return at;
    }
  }
  return -1;
}

/** Whether the last `startxref` still points at its table, as it does not once bytes are lost. */
function offsetsHold(bytes: Uint8Array, end: number) {
  const tail = latin1.decode(bytes.subarray(Math.max(0, end - 64), end));
  const offset = Number(/startxref\s+(\d+)\s*$/.exec(tail)?.[1] ?? NaN);
  // Offsets count from the header, which something may come before.
  const header = latin1.decode(bytes.subarray(0, 1024)).indexOf('%PDF-');
  return [offset, offset + header].some(
    (at) =>
      at >= 0 && /^\s*(xref|\d+\s+\d+\s+obj)/.test(latin1.decode(bytes.subarray(at, at + 32))),
  );
}

/** A page of its own for one that the tree lists again, sharing what it draws. */
function copyPage(context: PDFDocument['context'], page: PDFDict) {
  const copy = PDFPageLeaf.fromMapWithContext(new Map(page.entries()), context);
  const annots = copy.lookup(PDFName.of('Annots'));
  if (annots instanceof PDFArray) copy.set(PDFName.of('Annots'), annots.clone());
  return context.register(copy);
}

/**
 * Gives page tree nodes that lack their `/Type`, or count their pages wrongly, what they
 * should have, and a page listed twice a second object, as the viewer shows two.
 */
function repairTree(doc: PDFDocument) {
  const { context } = doc;
  const seen = new Set<PDFDict>();
  const walk = (ref: unknown, depth: number): number => {
    const node = ref instanceof PDFRef ? context.lookup(ref) : ref;
    if (!(node instanceof PDFDict) || seen.has(node) || depth > 100) {
      throw new PdfError('damaged');
    }
    seen.add(node);
    const kids = node.lookup(PDFName.of('Kids'));
    const Kind = kids instanceof PDFArray ? PDFPageTree : PDFPageLeaf;
    let typed = node;
    if (!(node instanceof Kind)) {
      if (!(ref instanceof PDFRef)) throw new PdfError('damaged');
      typed = Kind.fromMapWithContext(new Map(node.entries()), context);
      typed.set(PDFName.of('Type'), PDFName.of(Kind === PDFPageTree ? 'Pages' : 'Page'));
      context.assign(ref, typed);
    }
    if (!(kids instanceof PDFArray)) return 1;
    let count = 0;
    for (const [i, kid] of kids.asArray().entries()) {
      const child = kid instanceof PDFRef ? context.lookup(kid) : kid;
      const again = child instanceof PDFDict && seen.has(child) && !child.has(PDFName.of('Kids'));
      if (again) kids.set(i, copyPage(context, child));
      count += walk(again ? kids.get(i) : kid, depth + 1);
    }
    const stated = typed.lookup(PDFName.of('Count'));
    if (!(stated instanceof PDFNumber) || stated.asNumber() !== count) {
      typed.set(PDFName.of('Count'), context.obj(count));
    }
    return count;
  };
  walk(doc.catalog.get(PDFName.of('Pages')), 0);
}

/** Whether the viewer shows these same pages: as many, of the same sizes. */
async function sameAsViewer(pdf: Blob, pages: PDFPage[]) {
  const shown = await viewerPages(pdf);
  return (
    shown.length === pages.length &&
    pages.every((page, i) => {
      const size = displayedSize(geometry(page));
      const off = Math.abs(shown[i].width - size.width) + Math.abs(shown[i].height - size.height);
      return off < 0.1;
    })
  );
}

/**
 * pdf-lib reads a cut-off file without complaint and would write it back with pages gone,
 * so what it read is checked.
 */
async function parse(pdf: Blob, bytes: Uint8Array<ArrayBuffer>) {
  if (!latin1.decode(bytes.subarray(0, 1024)).includes('%PDF-')) throw new PdfError('damaged');
  // The end marker is the last thing written. Junk may follow it, but no objects.
  const end = lastEnd(bytes);
  if (end < 0 || /\d\s+\d+\s+obj\b/.test(latin1.decode(bytes.subarray(end)))) {
    throw new PdfError('damaged');
  }
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  repairTree(doc);
  const pages = doc.getPages();
  // pdf-lib takes the last of each object in the file, the viewer what the file's table
  // points at: they have to have found the same pages.
  if (!pages.length || !(await sameAsViewer(pdf, pages))) throw new PdfError('damaged');
  for (const { node } of pages) {
    const contents = node.get(PDFName.Contents);
    if (contents === undefined) continue;
    const resolved = doc.context.lookup(contents);
    const parts = resolved instanceof PDFArray ? resolved.asArray() : [contents];
    const present = parts.filter((part) => {
      const stream = doc.context.lookup(part);
      if (stream === undefined || stream === PDFNull) return false;
      if (!(stream instanceof PDFStream)) throw new PdfError('damaged');
      return true;
    });
    if (present.length === parts.length) continue;
    // A reference to nothing is allowed and draws nothing, unless the file has lost bytes.
    if (!offsetsHold(bytes, end)) throw new PdfError('damaged');
    node.set(PDFName.Contents, doc.context.obj(present));
  }
  return doc;
}

/** Why a file cannot be rewritten: `damaged` only if the viewer does show it. */
async function refusal(pdf: Blob, cause: unknown): Promise<Error> {
  const known = toPdfError(cause) as PdfError;
  if (known.code === 'too-large') return known;
  try {
    const source = await openRaw(pdf);
    const encrypted = await isEncrypted(source);
    await closeRaw(source);
    return new PdfError(readOnlyReason(pdf.size, encrypted) ?? 'damaged');
  } catch (error) {
    const unlocked = (error as PdfError).code === 'password';
    return unlocked ? new PdfError('protected') : toPdfError(error);
  }
}

export async function load(pdf: Blob): Promise<PDFDocument> {
  const bytes = await readBytes(pdf, MAX_WRITE_BYTES);
  try {
    return await parse(pdf, bytes);
  } catch (error) {
    if (error instanceof EncryptedPDFError) {
      throw new PdfError(readOnlyReason(pdf.size, true)!);
    }
    throw await refusal(pdf, error);
  }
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

interface Frame {
  /** What of the old content stays visible, and where it goes. */
  box: { x: number; y: number; width: number; height: number };
  matrix: Matrix;
}

/**
 * Moves what each page draws into a form of its own. A graphics state left open there, or
 * closed once too often, then cannot move what is drawn on the page afterwards; patterns
 * come along too. Old content streams that no page draws any more are dropped.
 */
export async function isolate(
  doc: PDFDocument,
  pages: PDFPage[],
  signal?: AbortSignal,
  frame: (page: PDFPage) => Frame = (page) => ({
    box: normalized(page.getMediaBox()),
    matrix: [1, 0, 0, 1, 0, 0],
  }),
) {
  const { context } = doc;
  const streams = (node: PDFPageLeaf) => {
    const contents = node.get(PDFName.Contents);
    const list = context.lookup(contents);
    return [contents, ...(list instanceof PDFArray ? list.asArray() : [])];
  };
  const replaced = new Set<unknown>();
  for (const page of pages) {
    await breathe(signal);
    const { node } = page;
    const { box, matrix } = frame(page);
    if (!node.Contents()) continue;
    streams(node).forEach((ref) => replaced.add(ref));
    // pdf-lib adds to the list it is given, which other pages may share.
    ownContents(node);
    const bounds = {
      left: box.x,
      bottom: box.y,
      right: box.x + box.width,
      top: box.y + box.height,
    };
    const form = await doc.embedPage(page, bounds, [1, 0, 0, 1, 0, 0]);
    await form.embed();
    const group = node.get(PDFName.of('Group'));
    if (group) context.lookup(form.ref, PDFStream).dict.set(PDFName.of('Group'), group);
    // All three, which pdf-lib looks for when it next draws on the page.
    const resources = { Font: {}, XObject: { Page: form.ref }, ExtGState: {} };
    node.set(PDFName.of('Resources'), context.obj(resources));
    const content = context.contentStream([
      pushGraphicsState(),
      concatTransformationMatrix(...matrix),
      drawObject('Page'),
      popGraphicsState(),
    ]);
    node.set(PDFName.Contents, context.obj([context.register(content)]));
  }
  for (const page of doc.getPages()) streams(page.node).forEach((ref) => replaced.delete(ref));
  replaced.forEach((ref) => ref instanceof PDFRef && context.delete(ref));
}

/** Gives the page its own list of content streams, so that drawing on it changes no other. */
export function ownContents(node: PDFPageLeaf) {
  const contents = node.lookup(PDFName.Contents);
  if (contents instanceof PDFArray) node.set(PDFName.Contents, contents.clone());
}
