// The pdf.js side: the library, its files, and opening a document with it.
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { breathe } from './queue';
import { MAX_VIEW_BYTES, PdfError, readBytes, toPdfError, type Size } from './types';

type Library = typeof import('pdfjs-dist');

let library: Promise<Library> | undefined;
let pageCount: { pagesNumber: number } | undefined;

/** Where the build puts the worker, character maps, fonts and decoders (vite-pdfjs-assets). */
const assets = (version: string) =>
  typeof location === 'undefined'
    ? undefined
    : new URL(`${import.meta.env.BASE_URL}pdfjs/${version}/`, location.href).href;

/**
 * The legacy build, which runs on Safari 16.4. Its worker is also what pdf.js imports to
 * parse on this thread where no worker starts.
 */
function loadLibrary(): Promise<Library> {
  library ??= import('pdfjs-dist/legacy/build/pdf.mjs').then(
    (loaded) => {
      const base = assets(loaded.version);
      if (base) loaded.GlobalWorkerOptions.workerSrc = `${base}pdf.worker.min.js`;
      pageCount = (loaded as unknown as { PagesMapper: { instance: typeof pageCount } }).PagesMapper
        .instance;
      return loaded as unknown as Library;
    },
    (error) => {
      library = undefined;
      throw error;
    },
  );
  return library;
}

export async function openRaw(pdf: Blob, password?: string): Promise<PDFDocumentProxy> {
  const data = await readBytes(pdf, MAX_VIEW_BYTES);
  const { getDocument, version, VerbosityLevel } = await loadLibrary();
  const base = assets(version);
  const task = getDocument({
    data,
    password,
    ...(base && {
      cMapUrl: `${base}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${base}standard_fonts/`,
      wasmUrl: `${base}wasm/`,
      iccUrl: `${base}iccs/`,
    }),
    // Its colour converter is loaded in a way only a worker is allowed to.
    ...(typeof Worker === 'undefined' && { useWorkerFetch: false }),
    // Never build code from what a file holds.
    isEvalSupported: false,
    verbosity: VerbosityLevel.ERRORS,
  });
  try {
    const doc = await task.promise;
    if (!doc.numPages) throw new PdfError('unreadable');
    return doc;
  } catch (error) {
    await task.destroy();
    const { name, code } = error as { name?: string; code?: number };
    // 1: a password is needed; 2: the one given is wrong.
    if (name === 'PasswordException') {
      throw new PdfError(code === 2 ? 'wrong-password' : 'password');
    }
    throw toPdfError(error);
  }
}

/**
 * The only way to a page. pdf.js 5.4 keeps one page count for all open documents, so a
 * smaller one opened later would hide pages of this one: it is set again before each call
 * that checks it, with no `await` in between.
 */
export function getPage(doc: PDFDocumentProxy, index: number): Promise<PDFPageProxy> {
  // A closed document would never answer.
  if (doc.loadingTask.destroyed) return Promise.reject(new PdfError('unreadable'));
  if (!Number.isInteger(index) || index < 0 || index >= doc.numPages) {
    return Promise.reject(new PdfError('invalid'));
  }
  pageCount!.pagesNumber = doc.numPages;
  return doc.getPage(index + 1);
}

/** Whether the file is encrypted at all, with a password to open it or without. */
export async function isEncrypted(doc: PDFDocumentProxy) {
  const { info } = await doc.getMetadata();
  return !!(info as { EncryptFilterName?: string }).EncryptFilterName;
}

export const closeRaw = (doc: PDFDocumentProxy) => doc.loadingTask.destroy().catch(() => {});

/** The sizes of the pages the viewer has shown of a file, for writes to be held against. */
const shown = new WeakMap<Blob, Size[]>();

export const rememberPages = (pdf: Blob, pages: Size[]) =>
  void shown.set(
    pdf,
    pages.map(({ width, height }) => ({ width, height })),
  );

/** As remembered; else the file is opened to see, at the cost of a second parse. */
export async function viewerPages(pdf: Blob): Promise<Size[]> {
  if (!shown.has(pdf)) {
    const doc = await openRaw(pdf);
    try {
      const pages: Size[] = [];
      for (let i = 0; i < doc.numPages; i++) {
        await breathe();
        const page = await getPage(doc, i);
        pages.push(page.getViewport({ scale: 1 }));
        page.cleanup();
      }
      rememberPages(pdf, pages);
    } finally {
      await closeRaw(doc);
    }
  }
  return shown.get(pdf)!;
}
