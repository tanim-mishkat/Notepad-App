// Viewing with pdf.js: what a document holds, drawing pages and reading their text.
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import { MAX_AREA, SAFE_AREA, sizeWithin } from '../../image/engine/geometry';
import {
  canAllocate,
  createSurface,
  release,
  toBlob,
  type Surface,
} from '../../image/engine/render';
import { abortError, throwIfAborted } from '../../image/engine/types';
import { normalizeRotation } from './geometry';
import { closeRaw, openRaw } from './pdfjs';
import { breathe } from './queue';
import { toTextItems } from './text';
import {
  PdfError,
  toPdfError,
  type PageInfo,
  type PdfDocument,
  type PdfInfo,
  type Size,
  type TextItem,
} from './types';

const FILLABLE = ['text', 'checkbox', 'radiobutton', 'combobox', 'listbox'];
/** No browser makes a canvas with a longer side. */
const MAX_CANVAS_SIDE = 32767;

export async function getPage(doc: PDFDocumentProxy, index: number): Promise<PDFPageProxy> {
  if (!Number.isInteger(index) || index < 0 || index >= doc.numPages) {
    throw new PdfError('invalid');
  }
  return doc.getPage(index + 1);
}

export async function describe(doc: PDFDocumentProxy, bytes: number): Promise<PdfInfo> {
  const pages: PageInfo[] = [];
  for (let i = 0; i < doc.numPages; i++) {
    await breathe();
    const page = await getPage(doc, i);
    const { width, height } = page.getViewport({ scale: 1 });
    pages.push({ width, height, rotation: normalizeRotation(page.rotate) });
    page.cleanup();
  }
  const encrypted = (await doc.getPermissions()) !== null;
  const { info } = await doc.getMetadata();
  const { Title } = info as { Title?: unknown };
  const fields = Object.values((await doc.getFieldObjects()) ?? {}).flat() as { type?: string }[];
  return {
    pages,
    encrypted,
    title: typeof Title === 'string' && Title ? Title : undefined,
    // An XFA form counts, though it cannot be filled.
    hasForm:
      fields.some((field) => FILLABLE.includes(field.type!)) ||
      !!(info as { IsXFAPresent?: boolean }).IsXFAPresent,
    bytes,
  };
}

/** `full`, or the largest size of its shape that this device can make a canvas of. */
function canvasSize(full: Size): Size {
  const side = Math.min(1, MAX_CANVAS_SIDE / Math.max(full.width, full.height));
  const size = sizeWithin(full, side, MAX_AREA);
  if (size.width * size.height <= SAFE_AREA || canAllocate(size)) return size;
  return sizeWithin(full, side, SAFE_AREA);
}

/** The latest call for each canvas, and what it is drawing. */
const drawing = new WeakMap<object, { task?: RenderTask }>();

export async function renderPage(
  doc: PDFDocumentProxy,
  index: number,
  target: HTMLCanvasElement | OffscreenCanvas,
  scale: number,
  signal?: AbortSignal,
): Promise<void> {
  throwIfAborted(signal);
  if (!(scale > 0 && Number.isFinite(scale))) throw new PdfError('invalid');
  const previous = drawing.get(target);
  const mine: { task?: RenderTask } = {};
  drawing.set(target, mine);
  previous?.task?.cancel();
  let page: PDFPageProxy | undefined;
  const cancel = () => mine.task?.cancel();
  signal?.addEventListener('abort', cancel);
  try {
    page = await getPage(doc, index);
    throwIfAborted(signal);
    if (drawing.get(target) !== mine) throw abortError();
    const full = page.getViewport({ scale });
    const size = canvasSize(full);
    const viewport = page.getViewport({ scale: (scale * size.width) / full.width });
    target.width = size.width;
    target.height = size.height;
    mine.task = page.render({ canvas: target as HTMLCanvasElement, viewport });
    await mine.task.promise;
  } catch (error) {
    if (signal?.aborted || (error as Error).name === 'RenderingCancelledException') {
      throw abortError();
    }
    throw toPdfError(error);
  } finally {
    signal?.removeEventListener('abort', cancel);
    page?.cleanup();
  }
}

/** A page on a canvas of its own, at `dpi` or as near as the device allows. */
export async function renderSurface(
  doc: PDFDocumentProxy,
  index: number,
  dpi: number,
  signal?: AbortSignal,
): Promise<Surface> {
  const page = await getPage(doc, index);
  const surface = createSurface(canvasSize(page.getViewport({ scale: dpi / 72 })));
  try {
    await renderPage(doc, index, surface.canvas, dpi / 72, signal);
    return surface;
  } catch (error) {
    release(surface);
    throw error;
  }
}

export async function pageText(doc: PDFDocumentProxy, index: number): Promise<TextItem[]> {
  const page = await getPage(doc, index);
  // Read by hand: Safari cannot iterate a stream.
  const reader = page.streamTextContent().getReader();
  const items: TextItem[] = [];
  const styles = {};
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    Object.assign(styles, value.styles);
    toTextItems(
      value.items,
      styles,
      page.getViewport({ scale: 1 }).transform,
      page.userUnit,
      items,
    );
  }
  page.cleanup();
  return items;
}

export async function info(pdf: Blob, password?: string): Promise<PdfInfo> {
  const doc = await openRaw(pdf, password);
  try {
    return await describe(doc, pdf.size);
  } finally {
    await closeRaw(doc);
  }
}

export async function open(pdf: Blob, password?: string): Promise<PdfDocument> {
  const doc = await openRaw(pdf, password);
  let details: PdfInfo;
  try {
    details = await describe(doc, pdf.size);
  } catch (error) {
    await closeRaw(doc);
    throw error;
  }
  return {
    info: details,
    render: (page, target, scale, signal) => renderPage(doc, page, target, scale, signal),
    text: (page) =>
      pageText(doc, page).catch((error) => {
        throw toPdfError(error);
      }),
    destroy: () => void closeRaw(doc),
  };
}

export async function pageToImage(
  pdf: Blob,
  page: number,
  { format, dpi }: { format: 'jpeg' | 'png'; dpi: number },
  signal?: AbortSignal,
): Promise<Blob> {
  if (!(dpi > 0 && Number.isFinite(dpi))) throw new PdfError('invalid');
  const doc = await openRaw(pdf);
  let surface: Surface | undefined;
  try {
    surface = await renderSurface(doc, page, dpi, signal);
    return await toBlob(surface.canvas, `image/${format}`, 0.92);
  } finally {
    release(surface);
    await closeRaw(doc);
  }
}

export async function extractPages<T>(
  pdf: Blob,
  read: (items: TextItem[]) => T,
  signal?: AbortSignal,
): Promise<T[]> {
  const doc = await openRaw(pdf);
  try {
    const pages: T[] = [];
    for (let i = 0; i < doc.numPages; i++) {
      await breathe(signal);
      pages.push(read(await pageText(doc, i)));
    }
    return pages;
  } finally {
    await closeRaw(doc);
  }
}
