// The pdf.js side: the library, its files, and opening a document with it.
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { MAX_VIEW_BYTES, PdfError, readBytes, toPdfError } from './types';

type Library = typeof import('pdfjs-dist');

let library: Promise<Library> | undefined;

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

export const closeRaw = (doc: PDFDocumentProxy) => doc.loadingTask.destroy().catch(() => {});
