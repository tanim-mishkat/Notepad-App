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
import { closeRaw, getPage, isEncrypted, openRaw, rememberPages } from './pdfjs';
import { breathe, enqueue, nextTurn } from './queue';
import { inReadingOrder, toTextItems } from './text';
import {
  PdfError,
  readOnlyReason,
  toPdfError,
  type PageInfo,
  type PdfDocument,
  type PdfInfo,
  type PdfLink,
  type Size,
  type TextItem,
} from './types';

const FILLABLE = ['text', 'checkbox', 'radiobutton', 'combobox', 'listbox'];
/** No browser makes a canvas with a longer side. */
const MAX_CANVAS_SIDE = 32767;
/** An address that can be passed on as written: a scheme, then plain ASCII. */
const AS_WRITTEN = /^[a-z][a-z\d+.-]*:[!-~]*$/i;

/** What pdf.js tells of a link annotation. */
interface LinkData {
  subtype: string;
  rect: number[];
  url?: string;
  unsafeUrl?: string;
  dest?: unknown;
  newWindow?: boolean;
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
  const encrypted = await isEncrypted(doc);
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
    readOnly: readOnlyReason(bytes, encrypted),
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

/**
 * pdf.js draws a page in slices an animation frame apart, which a hidden tab never gets.
 * For pictures that are not on screen the frames are taken out; what is drawn is the same.
 */
function withoutFrames(task: RenderTask) {
  const { _internalRenderTask } = task as unknown as {
    _internalRenderTask: { _useRequestAnimationFrame: boolean };
  };
  _internalRenderTask._useRequestAnimationFrame = false;
  task.onContinue = (proceed: () => void) => void nextTurn().then(proceed);
}

export async function renderPage(
  doc: PDFDocumentProxy,
  index: number,
  target: HTMLCanvasElement | OffscreenCanvas,
  scale: number,
  signal?: AbortSignal,
  offScreen = false,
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
    if (offScreen) withoutFrames(mine.task);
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
    await renderPage(doc, index, surface.canvas, dpi / 72, signal, true);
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
  return inReadingOrder(items);
}

/** The page a named or explicit destination is on, if the document has it. */
async function targetPage(doc: PDFDocumentProxy, dest: unknown): Promise<number | undefined> {
  const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
  if (!Array.isArray(explicit)) return;
  const [target] = explicit;
  const index: number = Number.isInteger(target)
    ? target
    : await doc.getPageIndex(target).catch(() => -1);
  if (index >= 0 && index < doc.numPages) return index;
}

export async function pageLinks(doc: PDFDocumentProxy, index: number): Promise<PdfLink[]> {
  const page = await getPage(doc, index);
  const viewport = page.getViewport({ scale: 1 });
  const links: PdfLink[] = [];
  for (const data of (await page.getAnnotations()) as LinkData[]) {
    if (data.subtype !== 'Link') continue;
    const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(data.rect);
    const rect = {
      x: Math.min(x1, x2),
      y: Math.min(y1, y2),
      width: Math.abs(x2 - x1),
      height: Math.abs(y2 - y1),
    };
    // pdf.js also makes a `url` of a script that opens one, always with `newWindow`, and of
    // a file name in another action, which has one only if it is a full address.
    if (data.url && data.newWindow === undefined) {
      links.push({ rect, url: AS_WRITTEN.test(data.unsafeUrl!) ? data.unsafeUrl : data.url });
    } else if (data.dest) {
      const target = await targetPage(doc, data.dest);
      if (target !== undefined) links.push({ rect, page: target });
    }
  }
  page.cleanup();
  // A lookup that failed because the document was closed must not pass for a missing page.
  if (doc.loadingTask.destroyed) throw new PdfError('unreadable');
  return links;
}

export async function info(pdf: Blob, password?: string): Promise<PdfInfo> {
  const doc = await openRaw(pdf, password);
  try {
    const details = await describe(doc, pdf.size);
    rememberPages(pdf, details.pages);
    return details;
  } finally {
    await closeRaw(doc);
  }
}

export async function open(pdf: Blob, password?: string): Promise<PdfDocument> {
  const doc = await openRaw(pdf, password);
  let details: PdfInfo;
  try {
    details = await describe(doc, pdf.size);
    rememberPages(pdf, details.pages);
  } catch (error) {
    await closeRaw(doc);
    throw error;
  }
  // pdf.js never answers what is waiting when a document closes; a job that never ends
  // would hold up every write queued behind it.
  const waiting = new Set<(error: Error) => void>();
  const whileOpen = <T>(job: Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      waiting.add(reject);
      job.then(resolve, (error) => reject(toPdfError(error))).finally(() => waiting.delete(reject));
    });
  const image: PdfDocument['image'] = (page, options, signal) =>
    enqueue(() => whileOpen(pageImage(doc, page, options, signal)), signal);
  return {
    info: details,
    image,
    render: (page, target, scale, signal) =>
      whileOpen(renderPage(doc, page, target, scale, signal)),
    text: (page) => whileOpen(pageText(doc, page)),
    links: (page) => whileOpen(pageLinks(doc, page)),
    destroy: () => {
      for (const reject of waiting) reject(new PdfError('unreadable'));
      void closeRaw(doc);
    },
  };
}

async function pageImage(
  doc: PDFDocumentProxy,
  index: number,
  { format, dpi }: { format: 'jpeg' | 'png'; dpi: number },
  signal?: AbortSignal,
): Promise<Blob> {
  if (!(dpi > 0 && Number.isFinite(dpi))) throw new PdfError('invalid');
  const surface = await renderSurface(doc, index, dpi, signal);
  try {
    return await toBlob(surface.canvas, `image/${format}`, 0.92);
  } finally {
    release(surface);
  }
}

export async function pageToImage(
  pdf: Blob,
  page: number,
  options: { format: 'jpeg' | 'png'; dpi: number },
  signal?: AbortSignal,
): Promise<Blob> {
  const doc = await openRaw(pdf);
  try {
    return await pageImage(doc, page, options, signal);
  } finally {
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
